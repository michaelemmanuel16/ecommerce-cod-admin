/**
 * Link a saved payout line to its order: the held money (2040) pays an order that became Delivered after the payout was saved.
 * Fixture: each partner keeps 25 on a delivered order of 200, so a collection holds 175 and a line brings 175 net.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache } from '../../mcp/auth';
import { confirm, STALE_REASON } from '../../services/aiActionService';
import { confirmOne } from '../../services/aiActionAppService';
import agentReconciliationService from '../../services/agentReconciliationService';
import { FinancialSyncService } from '../../services/financialSyncService';
import { transitionOrder } from '../../services/orderStateMachine';
import { updateFinding } from '../../services/findingService';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { recordPartnerPayout, parsePartnerPayout } from '../../services/partnerSettlementService';
import * as fx from './helpers/settlementFixtures';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';
import { accountBalance } from './helpers/ledgerPost';
import { agentOf } from './helpers/aiAgent';
import { expectPlainPreview } from './helpers/plainPreview';

jest.setTimeout(180_000);

let tenantId: string;
let otherTenantId: string;
let owner: { id: number; token: string };
let admin: { id: number; token: string };
let manager: { id: number; token: string };
let clerk: { id: number; token: string };
let foreignOwner: { id: number; token: string };
let customerId: number;
let seq = 0;

const world = () => ({ tenantId, customerId, actorId: owner.id });
const mkPartner = async (label: string) => (await fx.mkPartner(tenantId, `${label}${++seq}`, { fees: { delivered: 25 } })).id;
const onTheRoad = (partnerId: number, total = 200) => fx.mkOrder(world(), partnerId, 'out_for_delivery', { total });
const deliverNow = async (orderId: number) => {
  await runInTenant(tenantId, () => transitionOrder(orderId, 'delivered', { kind: 'user', userId: owner.id, role: 'super_admin' }));
  await runInTenant(tenantId, () => FinancialSyncService.batchSyncOrders([orderId], owner.id));
};
const line = (orderId: number, charge = 25, extra: Record<string, unknown> = {}) => ({ externalOrderRef: `PX-${orderId}`, orderId, expAmount: 200, charge, ...extra });
const payout = (partnerId: number, payoutAmount: number, lines: Array<Record<string, unknown>>, reference = `LINK-${++seq}`) =>
  runInTenant(tenantId, () => recordPartnerPayout({ id: owner.id }, parsePartnerPayout({ partnerId, payoutDate: '2026-10-20', payoutAmount, reference, lines })));
const link = (lineId: number, orderId: number, token = owner.token) => request(app).post(`/api/partner-settlements/lines/${lineId}/link`).set(bearer(token)).send({ orderId });
const preview = (lineId: number, orderId: number, token = owner.token) => request(app).post(`/api/partner-settlements/lines/${lineId}/link/preview`).set(bearer(token)).send({ orderId });

const CODES = ['1010', '1015', '2040', '5070', '5100'] as const;
const books = async () => Object.fromEntries(await Promise.all(CODES.map(async (c) => [c, await accountBalance(tenantId, c)]))) as Record<(typeof CODES)[number], number>;
const moved = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(a).map((k) => [k, Math.round((b[k] - a[k]) * 100) / 100]));
const collectionOf = (orderId: number) => prismaBase.agentCollection.findUniqueOrThrow({ where: { orderId } });
const settlementOf = (id: number) => prismaBase.partnerSettlement.findUniqueOrThrow({ where: { id } });
const agentBalance = async (partnerId: number) => {
  const b = await prismaBase.agentBalance.findUniqueOrThrow({ where: { agentId: partnerId } });
  return { collected: Number(b.totalCollected), deposited: Number(b.totalDeposited), current: Number(b.currentBalance) };
};
const finding = (type: string, subjectId: number | string) => prismaBase.finding.findFirst({ where: { tenantId, type: type as any, subjectId: String(subjectId) }, orderBy: { id: 'desc' } });
const linesOfEntry = async (where: Record<string, unknown>) => (await prismaBase.journalEntry.findFirstOrThrow({ where: { tenantId, ...where }, include: { transactions: { include: { account: true } } } }))
  .transactions.map((t) => [t.account.code, Number(t.debitAmount), Number(t.creditAmount)]).sort();

beforeAll(async () => {
  tenantId = (await createTenant('Line Link', { currency: 'GHS' })).id;
  otherTenantId = (await createTenant('Line Link Other', { currency: 'GHS' })).id;
  await seedTenantDefaults(tenantId);
  await seedTenantDefaults(otherTenantId);
  customerId = await fx.mkCustomer(tenantId, `+2332${String(Date.now()).slice(-8)}`);
  owner = await mkUser(tenantId, 'lowner', 'super_admin');
  admin = await mkUser(tenantId, 'ladmin', 'admin');
  manager = await mkUser(tenantId, 'lmanager', 'manager');
  clerk = await mkUser(tenantId, 'lclerk', 'accountant');
  foreignOwner = await mkUser(otherTenantId, 'lforeign', 'super_admin');
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await deleteTenantRows([tenantId, otherTenantId]);
  await prismaBase.$disconnect();
});

describe('the order became Delivered after the payout was saved', () => {
  it('links two lines one by one: 2040, the collection, the Findings and the status follow', async () => {
    const partner = await mkPartner('kofi');
    const [a, b] = [await onTheRoad(partner), await onTheRoad(partner)];
    const s = await payout(partner, 350, [line(a), line(b)]);
    expect(s).toMatchObject({ status: 'unmatched', unmatchedLines: 2, unappliedAmount: '350.00' });
    await deliverNow(a);
    await deliverNow(b);
    const before = await books();

    // The window opens with the order the list named
    const got = await request(app).get(`/api/partner-settlements/lines/${s.lines[0].id}`).set(bearer(owner.token));
    expect(got.status).toBe(200);
    expect(got.body.line).toMatchObject({ suggestedOrderId: a, blockedReason: null, net: '175.00', heldAmount: '350.00', note: 'The order is out for delivery, not delivered' });

    // The preview writes nothing
    const pre = await preview(s.lines[0].id, a);
    expect(pre.status).toBe(200);
    expect(pre.body.preview).toMatchObject({ appliedToOrder: '175.00', orderLeftUnpaid: '0.00', heldBefore: '350.00', heldAfter: '175.00', statusBefore: 'unmatched', statusAfter: 'unmatched', unmatchedLinesLeft: 1, customerName: 'Ama Mensah' });
    expect(await books()).toEqual(before);
    expect((await collectionOf(a)).status).toBe('draft');

    // First line: one line is still open, so the payout keeps "Lines to check"
    const first = await link(s.lines[0].id, a);
    expect(first.status).toBe(200);
    expect(first.body.settlement).toMatchObject({ status: 'unmatched', unmatchedLines: 1, matchedLines: 1, unappliedAmount: '175.00' });
    expect(first.body.settlement.lines[0]).toMatchObject({ matched: true, orderId: a, matchedBy: 'linked', note: null, outcome: 'delivered' });
    expect(moved(before, await books())).toEqual({ '1010': 0, '1015': -175, '2040': -175, '5070': 0, '5100': 0 });
    expect(await linesOfEntry({ externalRef: `payout-line-link:${s.lines[0].id}` })).toEqual([['1015', 0, 175], ['2040', 175, 0]]);
    expect(await collectionOf(a)).toMatchObject({ status: 'reconciled', settlementLineId: s.lines[0].id });
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: a } })).paymentStatus).toBe('reconciled');
    const lineFinding = await finding('unmatched_line', s.lines[0].id);
    expect(lineFinding).toMatchObject({ status: 'closed', explanation: `Linked to order #${a}.`, resolvedById: owner.id });
    const excess = await finding('excess_deposit', s.depositId!);
    expect(excess).toMatchObject({ status: 'open' });
    expect(Number(excess!.amount)).toBe(175);

    // Last line: the payout leaves "Lines to check" and nothing is held
    const last = await link(s.lines[1].id, b);
    expect(last.body.settlement).toMatchObject({ status: 'matched', unmatchedLines: 0, unappliedAmount: '0.00', expectedNet: '350.00', shortAmount: '0.00' });
    const closed = await finding('excess_deposit', s.depositId!);
    expect(closed).toMatchObject({ status: 'closed' });
    expect(Number(closed!.amount)).toBe(0);
    expect(moved(before, await books())).toMatchObject({ '1010': 0, '1015': -350, '2040': -350 });
    expect(await agentBalance(partner)).toEqual({ collected: 350, deposited: 350, current: 0 });
    expect(await prismaBase.auditLog.count({ where: { tenantId, resource: 'partner_settlement', resourceId: String(s.id), action: 'update' } })).toBe(2);
  });

  it('ends in the same state as a payout saved after the order was Delivered (charge 35 against a fee of 25)', async () => {
    const run = async (late: boolean) => {
      const partner = await mkPartner('same');
      const [a, b] = [await fx.mkDeliveredOrder(world(), partner), await onTheRoad(partner)];
      const start = await books();
      if (!late) await deliverNow(b);
      const s = await payout(partner, 340, [line(a), line(b, 35)]);
      if (late) {
        await deliverNow(b);
        expect((await link(s.lines[1].id, b)).status).toBe(200);
      }
      const end = await settlementOf(s.id);
      const order = await prismaBase.order.findUniqueOrThrow({ where: { id: b } });
      const coll = await collectionOf(b);
      const variance = await finding('charge_variance', s.lines[1].id);
      return {
        books: moved(start, await books()), balance: await agentBalance(partner),
        payout: { status: end.status, expectedNet: Number(end.expectedNet), short: Number(end.shortAmount), held: Number(end.unappliedAmount), needsReview: end.needsReview },
        order: { fee: Number(order.deliveryFee), source: order.deliveryFeeSource, payment: order.paymentStatus },
        collection: { status: coll.status, amount: Number(coll.amount), allocated: Number(coll.allocatedAmount), linked: coll.settlementLineId === s.lines[1].id },
        variance: { status: variance?.status, amount: Number(variance?.amount) },
      };
    };
    const atSave = await run(false);
    expect(atSave).toMatchObject({ payout: { status: 'matched', needsReview: true }, order: { fee: 35, source: 'settlement' }, collection: { status: 'reconciled', amount: 165 }, variance: { status: 'open', amount: 10 } });
    expect(await run(true)).toEqual(atSave);
  });

  it('a charge equal to the fee, or close to it, opens no charge_variance Finding', async () => {
    const partner = await mkPartner('close');
    const a = await onTheRoad(partner);
    const s = await payout(partner, 174, [line(a, 26)]);
    await deliverNow(a);
    expect((await link(s.lines[0].id, a)).body.settlement).toMatchObject({ status: 'matched', needsReview: false });
    expect(await finding('charge_variance', s.lines[0].id)).toBeNull();
    expect(await linesOfEntry({ externalRef: `trueup:${s.id}:line:${s.lines[0].id}` })).toEqual([['1015', 0, 1], ['5070', 1, 0]]);
  });
});

describe('gaps follow the rules of save time', () => {
  it('less money held than the line is worth: the order is part paid and the payout is short', async () => {
    const partner = await mkPartner('short');
    const a = await onTheRoad(partner);
    const s = await payout(partner, 100, [line(a)]);
    await deliverNow(a);
    const res = await link(s.lines[0].id, a);
    expect(res.body.link).toMatchObject({ appliedToOrder: '100.00', orderLeftUnpaid: '75.00', statusAfter: 'short', shortAmount: '75.00' });
    expect(res.body.settlement).toMatchObject({ status: 'short', shortAmount: '75.00', unappliedAmount: '0.00' });
    const c = await collectionOf(a);
    expect([c.status, Number(c.allocatedAmount)]).toEqual(['draft', 100]);
    const short = await finding('short_pay', s.id);
    expect(short).toMatchObject({ status: 'open' });
    expect(Number(short!.amount)).toBe(75);
    expect(res.body.settlement.findings).toContainEqual({ id: short!.id, type: 'short_pay' });
  });

  it('the line brought more than the order owes: the rest stays held and the payout is over', async () => {
    const partner = await mkPartner('more');
    const a = await onTheRoad(partner, 180);
    const s = await payout(partner, 175, [line(a)]);
    await deliverNow(a);
    const res = await link(s.lines[0].id, a);
    // The order owes 180 less the fee of 25: 155 of the 175 pays it
    expect(res.body.settlement).toMatchObject({ unmatchedLines: 0, unappliedAmount: '20.00' });
    expect((await collectionOf(a)).status).toBe('reconciled');
    expect(Number((await finding('excess_deposit', s.depositId!))!.amount)).toBe(20);
  });
});

describe('refusals', () => {
  it('an order that is not Delivered, of another partner, unknown, or of another tenant is refused with the reason; nothing changes', async () => {
    const partner = await mkPartner('ref');
    const other = await mkPartner('refother');
    const a = await onTheRoad(partner);
    const theirs = await fx.mkDeliveredOrder(world(), other);
    const s = await payout(partner, 175, [line(a)]);
    const foreignCustomer = await fx.mkCustomer(otherTenantId, `+2332${String(Date.now() + 5).slice(-8)}`);
    const foreign = await fx.mkOrder({ tenantId: otherTenantId, customerId: foreignCustomer, actorId: foreignOwner.id }, null, 'delivered');
    const before = await books();
    const cases: Array<[number, number, RegExp]> = [
      [a, 409, /The order is out for delivery, not delivered/],
      [theirs, 409, /assigned to another delivery partner/],
      [foreign, 404, /was not found/],
      [2_000_000_000, 404, /was not found/],
    ];
    for (const [orderId, status, message] of cases) {
      for (const res of [await preview(s.lines[0].id, orderId), await link(s.lines[0].id, orderId)]) {
        expect({ orderId, status: res.status }).toEqual({ orderId, status });
        expect(res.body.error).toMatch(message);
      }
    }
    expect(await books()).toEqual(before);
    expect(await settlementOf(s.id)).toMatchObject({ status: 'unmatched' });
    expect(await finding('unmatched_line', s.lines[0].id)).toMatchObject({ status: 'open' });
  });

  it('an order already settled by another payout is refused', async () => {
    const partner = await mkPartner('settled');
    const a = await onTheRoad(partner);
    const s = await payout(partner, 175, [line(a)]);
    await deliverNow(a);
    expect(await payout(partner, 175, [line(a)])).toMatchObject({ status: 'matched' });
    const before = await books();
    const res = await link(s.lines[0].id, a);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/The cash for this order is already settled/);
    expect(await books()).toEqual(before);
  });

  it('a second link of the same line, or of the same order, is refused; two at once pay once', async () => {
    const partner = await mkPartner('twice');
    const [a, b] = [await onTheRoad(partner), await onTheRoad(partner)];
    const s = await payout(partner, 350, [line(a), { externalOrderRef: 'NO-ORDER', expAmount: 200, charge: 25 }]);
    await deliverNow(a);
    await deliverNow(b);
    const before = await books();
    const race = await Promise.all([link(s.lines[0].id, a), link(s.lines[0].id, a), link(s.lines[1].id, a)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(moved(before, await books())).toMatchObject({ '1015': -175, '2040': -175 });
    const winner = race.findIndex((r) => r.status === 200) === 2 ? 1 : 0;
    expect((await link(s.lines[winner].id, b)).body.error).toBe(`This line is already matched to order #${a}`);
    expect((await link(s.lines[1 - winner].id, a)).body.error).toMatch(/already settled/);
  });

  it('held money that was written off cannot pay an order', async () => {
    const partner = await mkPartner('off');
    const a = await onTheRoad(partner);
    const s = await payout(partner, 175, [line(a)]);
    await deliverNow(a);
    const excess = await finding('excess_deposit', s.depositId!);
    await runInTenant(tenantId, () => updateFinding({ id: owner.id, role: 'super_admin' } as any, excess!.id, { status: 'written_off', explanation: 'Kept' }));
    const before = await books();
    const res = await link(s.lines[0].id, a);
    expect([res.status, res.body.code ?? res.body.error]).toEqual([409, expect.anything()]);
    expect(JSON.stringify(res.body)).toMatch(/was written off/);
    expect((await request(app).get(`/api/partner-settlements/lines/${s.lines[0].id}`).set(bearer(owner.token))).body.line.blockedReason).toMatch(/was written off/);
    expect(await books()).toEqual(before);
  });

  it('only the owner and admins can link: a manager, an accountant and another tenant cannot', async () => {
    const partner = await mkPartner('perm');
    const a = await onTheRoad(partner);
    const s = await payout(partner, 175, [line(a)]);
    await deliverNow(a);
    const id = s.lines[0].id;
    for (const who of [manager, clerk]) {
      expect((await link(id, a, who.token)).status).toBe(403);
      expect((await preview(id, a, who.token)).status).toBe(403);
      expect((await request(app).get(`/api/partner-settlements/lines/${id}`).set(bearer(who.token))).status).toBe(403);
    }
    expect((await link(id, a, foreignOwner.token)).status).toBe(404);
    expect((await request(app).get(`/api/partner-settlements/lines/${id}`).set(bearer(foreignOwner.token))).status).toBe(404);
    expect((await link(id, a, admin.token)).status).toBe(200);
  });
});

it('a Finding someone explained before is closed by the link and keeps the earlier note', async () => {
  const partner = await mkPartner('note');
  const a = await onTheRoad(partner);
  const s = await payout(partner, 175, [line(a)]);
  await deliverNow(a);
  const f = await finding('unmatched_line', s.lines[0].id);
  await runInTenant(tenantId, () => updateFinding({ id: owner.id, role: 'super_admin' } as any, f!.id, { status: 'explained', explanation: 'Order was late' }));
  expect((await link(s.lines[0].id, a)).status).toBe(200);
  expect(await finding('unmatched_line', s.lines[0].id)).toMatchObject({ status: 'closed', explanation: `Linked to order #${a}. Earlier note: Order was late` });
});

it('rejecting the deposit after a link takes both entries back and leaves nothing in 2040', async () => {
  const partner = await mkPartner('reject');
  const a = await onTheRoad(partner);
  const start = await books();
  const s = await payout(partner, 175, [line(a)]);
  await deliverNow(a);
  expect((await link(s.lines[0].id, a)).status).toBe(200);
  await runInTenant(tenantId, () => agentReconciliationService.rejectDeposit(s.depositId!, owner.id, 'Wrong payout'));
  // Only the delivery is left in the books: 175 with the partner and the fee of 25
  expect(moved(start, await books())).toMatchObject({ '1010': 0, '1015': 175, '2040': 0, '5070': 25 });
  expect(Number((await collectionOf(a)).allocatedAmount)).toBe(0);
  expect((await agentBalance(partner)).current).toBe(175);
});

describe('the MCP tool partner_payout_line_link', () => {
  const setUp = async (label: string) => {
    const partner = await mkPartner(label);
    const a = await onTheRoad(partner);
    const s = await payout(partner, 175, [line(a)]);
    await deliverNow(a);
    return { a, s, input: { partnerId: partner, reference: s.reference, externalOrderRef: `px-${a}`, orderId: a } };
  };
  const agent = (roleName: string) => agentOf(tenantId, { slug: `link-${++seq}`, roleName });

  it('proposes with a preview, changes nothing, and links after the confirm, once', async () => {
    const { a, s, input } = await setUp('mcp');
    const who = await agent('Owner');
    const before = await books();
    const res = await runTool('partner_payout_line_link', input, who.ctx);
    if (res.status !== 'proposed') throw new Error(JSON.stringify(res));
    expectPlainPreview('partner_payout_line_link', res.preview);
    expect(res.preview.summary).toContain(`to order #${a}: GH₵175 of the held money pays the order. Held money goes from GH₵175 to GH₵0.`);
    expect(res.preview.after).toMatchObject({ 'Payout status': 'matched', 'Applied to order': 'GH₵175' });
    expect(await books()).toEqual(before);

    // A manager may not confirm an owner and admin change in the app; the owner may
    await expect(confirmOne(tenantId, { id: manager.id, role: 'manager' }, res.actionId)).rejects.toMatchObject({ statusCode: 403 });
    expect(await confirm(tenantId, res.actionId, { id: owner.id, channel: 'app' })).toMatchObject({ status: 'done' });
    expect(moved(before, await books())).toMatchObject({ '1015': -175, '2040': -175 });
    expect(await settlementOf(s.id)).toMatchObject({ status: 'matched' });
    await expect(confirm(tenantId, res.actionId, { id: owner.id, channel: 'app' })).rejects.toMatchObject({ statusCode: 409 });
    expect(await runTool('partner_payout_line_link', input, who.ctx)).toMatchObject({ status: 'error', error: `This line is already matched to order #${a}` });
  });

  it('a proposal goes stale when the line was linked meanwhile', async () => {
    const { a, s, input } = await setUp('stale');
    const res = await runTool('partner_payout_line_link', input, (await agent('Admin')).ctx);
    if (res.status !== 'proposed') throw new Error(JSON.stringify(res));
    expect((await link(s.lines[0].id, a)).status).toBe(200);
    expect(await confirm(tenantId, res.actionId, { id: owner.id, channel: 'app' })).toMatchObject({ status: 'failed', reason: STALE_REASON });
  });

  it('a key that is not an Owner or Admin agent is denied, and an unknown payout or line is named', async () => {
    const { input } = await setUp('deny');
    expect(await runTool('partner_payout_line_link', input, (await agent('Finance clerk')).ctx)).toMatchObject({ status: 'denied', error: 'Only an Admin agent can do this.' });
    const who = await agent('Admin');
    expect(await runTool('partner_payout_line_link', { ...input, reference: 'nope' }, who.ctx)).toMatchObject({ status: 'error', error: expect.stringContaining('No payout with reference "nope"') });
    expect(await runTool('partner_payout_line_link', { ...input, externalOrderRef: 'nope' }, who.ctx)).toMatchObject({ status: 'error', error: expect.stringContaining('has no line "nope"') });
  });
});

it('every account balance equals the sum of its lines', async () => {
  const accounts = await prismaBase.account.findMany({ where: { tenantId }, include: { transactions: true } });
  for (const acc of accounts) {
    const sum = acc.transactions.reduce((n, t) => n + (acc.normalBalance === 'debit' ? 1 : -1) * (Number(t.debitAmount) - Number(t.creditAmount)), 0);
    expect({ code: acc.code, balance: Number(acc.currentBalance) }).toEqual({ code: acc.code, balance: Math.round(sum * 100) / 100 });
  }
});
