/**
 * M5-T08 (COD-49): Findings service and API (F-909): list, filter, assign, explain, write off, and the auto-close of a
 * short_pay Finding when a later settlement clears its cause. Two tenants.
 */
import { setRoleGrid } from './helpers/roleGrid';
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import '../mocks/logger.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { closeClearedShortPays } from '../../services/findingService';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { mkCollection, mkCustomer } from './helpers/settlementFixtures';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(120_000);

let tenantId: string;
let otherTenantId: string;
let owner: { id: number; token: string };
let clerk: { id: number; token: string };
let manager: { id: number; token: string };
let rep: { id: number; token: string };
let otherOwner: { id: number; token: string };
const ids: Record<string, number> = {};

const mkFinding = (type: string, extra: Record<string, unknown> = {}, tid = tenantId) =>
  prismaBase.finding.create({ data: { tenantId: tid, type: type as any, subjectType: 'test', subjectId: `${Date.now()}-${Math.random()}`, amount: 50, ...extra } });
const patch = (token: string, id: number, body: Record<string, unknown>) =>
  request(app).patch(`/api/findings/${id}`).set(bearer(token)).send(body);

beforeAll(async () => {
  tenantId = (await createTenant('Findings')).id;
  otherTenantId = (await createTenant('Findings Other')).id;
  await seedTenantDefaults(tenantId);
  await seedTenantDefaults(otherTenantId);
  owner = await mkUser(tenantId, 'fowner', 'super_admin');
  clerk = await mkUser(tenantId, 'fclerk', 'accountant');
  manager = await mkUser(tenantId, 'fmanager', 'manager');
  rep = await mkUser(tenantId, 'frep', 'sales_rep');
  otherOwner = await mkUser(otherTenantId, 'fother', 'super_admin');
  // The accountant holds financial:update in this tenant (the matrix is the tenant's to change)
  await setRoleGrid(tenantId, 'accountant', { financial: ['view', 'create', 'update'] });
}, 60000);

afterAll(async () => {
  await deleteTenantRows([tenantId, otherTenantId]);
  await prismaBase.$disconnect();
});

describe('payout items: GET /api/findings/items and accept all', () => {
  let payoutTenant: string;
  let boss: { id: number; token: string };
  let seller: { id: number; token: string };
  let payoutId: number;
  let secondId: number;
  const inPayout: number[] = [];
  const items = (token: string, query = '') => request(app).get(`/api/findings/items${query}`).set(bearer(token));
  const accept = (token: string, id: number, body: Record<string, unknown>) => request(app).post(`/api/findings/payouts/${id}/accept`).set(bearer(token)).send(body);

  beforeAll(async () => {
    payoutTenant = (await createTenant('Finding Items')).id;
    await seedTenantDefaults(payoutTenant);
    boss = await mkUser(payoutTenant, 'iowner', 'super_admin');
    seller = await mkUser(payoutTenant, 'irep', 'sales_rep');
    const partner = await mkUser(payoutTenant, 'Logi', 'delivery_agent');
    const mkPayout = async (reference: string) => (await prismaBase.partnerSettlement.create({
      data: { tenantId: payoutTenant, partnerId: partner.id, payoutDate: new Date('2026-12-26'), payoutAmount: 900, unappliedAmount: 460, reference, status: 'unmatched' },
    })).id;
    payoutId = await mkPayout('P-1');
    secondId = await mkPayout('P-2');
    for (const type of ['unmatched_line', 'unmatched_line', 'excess_deposit']) inPayout.push((await mkFinding(type, { settlementId: payoutId }, payoutTenant)).id);
    await mkFinding('short_pay', { settlementId: secondId }, payoutTenant);
    // Opened before payouts were grouped: each keeps its own row
    await mkFinding('unmatched_line', {}, payoutTenant);
    await mkFinding('charge_variance', {}, payoutTenant);
  });
  afterAll(() => deleteTenantRows([payoutTenant]));

  it('gives one item for each payout and one for each other Finding, and never splits a payout over pages', async () => {
    const all = await items(boss.token, '?status=open');
    expect(all.status).toBe(200);
    expect(all.body.pagination.total).toBe(4);
    expect(all.body.items.map((i: any) => [i.payout?.id ?? null, i.findings.length])).toEqual([[null, 1], [null, 1], [secondId, 1], [payoutId, 3]]);
    expect(all.body.items[3].payout).toEqual({ id: payoutId, reference: 'P-1', partnerName: 'Logi T', payoutDate: '2026-12-26', heldAmount: '460.00' });
    const last = await items(boss.token, '?status=open&limit=1&page=4');
    expect(last.body.items[0].findings.map((f: any) => f.id)).toEqual(inPayout);
    const counts = await request(app).get('/api/nav/counts').set(bearer(boss.token));
    expect(counts.body.financeOpen).toBe(4);
  });

  it('refuses a role with no finance access, a missing note, another tenant, and a Finding of another payout', async () => {
    expect((await items(seller.token)).status).toBe(403);
    expect((await accept(seller.token, payoutId, { findingIds: inPayout, explanation: 'ok' })).status).toBe(403);
    expect((await accept(boss.token, payoutId, { findingIds: inPayout, explanation: ' ' })).status).toBe(400);
    expect((await accept(otherOwner.token, payoutId, { findingIds: inPayout, explanation: 'ok' })).status).toBe(409);
    expect((await accept(boss.token, secondId, { findingIds: inPayout, explanation: 'ok' })).status).toBe(409);
    expect((await items(otherOwner.token)).body.items.every((i: any) => i.payout === null)).toBe(true);
    expect(await prismaBase.finding.count({ where: { id: { in: inPayout }, status: 'open' } })).toBe(3);
  });

  it('accepts all as explained, writes off nothing and posts nothing; a second accept is refused', async () => {
    const entries = () => prismaBase.journalEntry.count({ where: { tenantId: payoutTenant } });
    const before = await entries();
    const res = await accept(boss.token, payoutId, { findingIds: inPayout, explanation: 'Fine', status: 'written_off' });
    expect([res.status, res.body]).toEqual([200, { accepted: 3 }]);
    const rows = await prismaBase.finding.findMany({ where: { id: { in: inPayout } } });
    expect(rows.every((f) => f.status === 'explained' && f.explanation === 'Fine' && f.resolvedById === boss.id)).toBe(true);
    expect(await entries()).toBe(before);
    expect(Number((await prismaBase.partnerSettlement.findUniqueOrThrow({ where: { id: payoutId } })).unappliedAmount)).toBe(460);
    expect(await prismaBase.auditLog.count({ where: { tenantId: payoutTenant, resource: 'partner_settlement', resourceId: String(payoutId) } })).toBe(1);
    expect((await accept(boss.token, payoutId, { findingIds: inPayout, explanation: 'Again' })).status).toBe(409);
  });
});

describe('GET /api/findings', () => {
  beforeAll(async () => {
    ids.short = (await mkFinding('short_pay', { assigneeId: clerk.id })).id;
    ids.cash = (await mkFinding('cash_gap')).id;
    ids.explained = (await mkFinding('short_pay', { status: 'explained', explanation: 'done' })).id;
    ids.foreign = (await mkFinding('short_pay', {}, otherTenantId)).id;
  });

  it('lists the tenant newest first and never another tenant', async () => {
    const res = await request(app).get('/api/findings').set(bearer(owner.token));
    expect(res.status).toBe(200);
    const got = res.body.findings.map((f: any) => f.id);
    expect(got).toEqual([ids.explained, ids.cash, ids.short]);
    expect(got).not.toContain(ids.foreign);
    expect(res.body.pagination.total).toBe(3);
  });

  it('filters by type, status and assignee', async () => {
    const byType = await request(app).get('/api/findings?type=short_pay').set(bearer(owner.token));
    expect(byType.body.findings.map((f: any) => f.id).sort()).toEqual([ids.short, ids.explained].sort());
    const byStatus = await request(app).get('/api/findings?type=short_pay&status=open').set(bearer(owner.token));
    expect(byStatus.body.findings.map((f: any) => f.id)).toEqual([ids.short]);
    const byAssignee = await request(app).get(`/api/findings?assigneeId=${clerk.id}`).set(bearer(owner.token));
    expect(byAssignee.body.findings.map((f: any) => f.id)).toEqual([ids.short]);
    expect(byAssignee.body.findings[0].assignee.id).toBe(clerk.id);
    const unassigned = await request(app).get('/api/findings?assigneeId=none').set(bearer(owner.token));
    expect(unassigned.body.findings.map((f: any) => f.id)).toEqual([ids.explained, ids.cash]);
  });

  it('rejects an unknown type or status and a role without financial:view', async () => {
    expect((await request(app).get('/api/findings?type=nope').set(bearer(owner.token))).status).toBe(400);
    expect((await request(app).get('/api/findings?status=nope').set(bearer(owner.token))).status).toBe(400);
    expect((await request(app).get('/api/findings').set(bearer(rep.token))).status).toBe(403);
  });
});

describe('PATCH /api/findings/:id', () => {
  it('assigns and unassigns, and refuses an assignee of another tenant', async () => {
    const f = await mkFinding('cash_gap');
    const res = await patch(owner.token, f.id, { assigneeId: manager.id });
    expect(res.status).toBe(200);
    expect(res.body.finding.assignee.id).toBe(manager.id);
    expect(res.body.finding.status).toBe('open');
    expect(await prismaBase.notification.count({ where: { tenantId, userId: manager.id, type: 'finding_assigned' } })).toBe(1);
    // the same assignee again, and assigning yourself, notify nobody
    await patch(owner.token, f.id, { assigneeId: manager.id });
    const mine = await mkFinding('cash_gap');
    await patch(owner.token, mine.id, { assigneeId: owner.id });
    expect(await prismaBase.notification.count({ where: { tenantId, userId: owner.id, type: 'finding_assigned' } })).toBe(0);
    expect(await prismaBase.notification.count({ where: { tenantId, userId: manager.id, type: 'finding_assigned' } })).toBe(1);
    expect((await patch(owner.token, f.id, { assigneeId: otherOwner.id })).status).toBe(400);
    const cleared = await patch(owner.token, f.id, { assigneeId: null });
    expect(cleared.body.finding.assignee).toBeNull();
  });

  it('explains with a note, and needs the note', async () => {
    const f = await mkFinding('short_pay');
    expect((await patch(owner.token, f.id, { status: 'explained' })).status).toBe(400);
    const res = await patch(clerk.token, f.id, { status: 'explained', explanation: 'Partner paid on Monday' });
    expect(res.status).toBe(200);
    expect(res.body.finding).toMatchObject({ status: 'explained', explanation: 'Partner paid on Monday', resolvedById: clerk.id });
    expect(res.body.finding.resolvedAt).toBeTruthy();
    // a second change on a closed Finding is a 409
    expect((await patch(owner.token, f.id, { status: 'explained', explanation: 'again' })).status).toBe(409);
  });

  it('a write-off is owner only and needs a note', async () => {
    const f = await mkFinding('short_pay');
    expect((await patch(clerk.token, f.id, { status: 'written_off', explanation: 'lost' })).status).toBe(403);
    expect((await patch(owner.token, f.id, { status: 'written_off' })).status).toBe(400);
    const res = await patch(owner.token, f.id, { status: 'written_off', explanation: 'Partner closed down' });
    expect(res.status).toBe(200);
    expect(res.body.finding.status).toBe('written_off');
  });

  it('needs financial:update, and another tenant sees 404', async () => {
    const f = await mkFinding('cash_gap');
    expect((await patch(manager.token, f.id, { assigneeId: clerk.id })).status).toBe(403);
    expect((await patch(otherOwner.token, f.id, { assigneeId: otherOwner.id })).status).toBe(404);
    expect((await patch(owner.token, f.id, {})).status).toBe(400);
  });

  it('two people resolving at once: one wins, the other gets 409', async () => {
    const f = await mkFinding('short_pay');
    const [a, b] = await Promise.all([
      patch(owner.token, f.id, { status: 'explained', explanation: 'A' }),
      patch(clerk.token, f.id, { status: 'explained', explanation: 'B' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('writes one audit row per change', async () => {
    const f = await mkFinding('cash_gap');
    await patch(owner.token, f.id, { assigneeId: clerk.id });
    expect(await prismaBase.auditLog.count({ where: { tenantId, resource: 'finding', resourceId: String(f.id) } })).toBe(1);
  });
});

describe('closeClearedShortPays', () => {
  let partnerId: number;
  const mkSettlement = async (reference: string, orderIds: number[]) => {
    const s = await prismaBase.partnerSettlement.create({
      data: { tenantId, partnerId, payoutDate: new Date(), payoutAmount: 10, shortAmount: 10, reference, status: 'short' },
    });
    for (const orderId of orderIds) {
      await prismaBase.partnerSettlementLine.create({ data: { tenantId, settlementId: s.id, orderId, externalOrderRef: String(orderId), expAmount: 100, matched: true } });
    }
    return s;
  };

  beforeAll(async () => {
    partnerId = (await mkUser(tenantId, 'fpartner', 'delivery_agent', { kind: 'person' })).id;
    ids.customer = await mkCustomer(tenantId, `+2332${String(Date.now()).slice(-8)}`);
  });

  const mkOrderWithCollection = async (status: 'draft' | 'reconciled') => {
    const order = await prismaBase.order.create({
      data: { customerId: ids.customer, status: 'delivered', subtotal: 100, totalAmount: 100, codAmount: 100, deliveryAgentId: partnerId, tenantId } as any,
    });
    await mkCollection(tenantId, order.id, partnerId, 100, status);
    return order.id;
  };

  it('closes a short_pay Finding as explained when no matched order is unpaid any more, and leaves the others', async () => {
    const paid = await mkOrderWithCollection('reconciled');
    const unpaid = await mkOrderWithCollection('draft');
    const cleared = await mkSettlement(`C-${Date.now()}`, [paid]);
    const notCleared = await mkSettlement(`N-${Date.now()}`, [paid, unpaid]);
    const fCleared = await mkFinding('short_pay', { subjectType: 'partner_settlement', subjectId: String(cleared.id) });
    const fNot = await mkFinding('short_pay', { subjectType: 'partner_settlement', subjectId: String(notCleared.id) });

    const closed = await runInTenant(tenantId, () => closeClearedShortPays(prismaBase as any, partnerId, 'PAY-77'));
    expect(closed).toEqual([fCleared.id]);
    const after = await prismaBase.finding.findUniqueOrThrow({ where: { id: fCleared.id } });
    expect(after).toMatchObject({ status: 'explained', explanation: 'Cleared by settlement PAY-77', resolvedById: null });
    expect(after.resolvedAt).toBeTruthy();
    expect((await prismaBase.finding.findUniqueOrThrow({ where: { id: fNot.id } })).status).toBe('open');
  });
});

describe('a write-off posts to the ledger (F-909)', () => {
  const bal = async (code: string) => Number((await prismaBase.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code } } })).currentBalance);
  const entriesOf = (findingId: number) => prismaBase.journalEntry.findMany({
    where: { tenantId, sourceType: 'finding_writeoff', sourceId: findingId }, include: { transactions: { include: { account: true } } },
  });
  const lines = (e: Awaited<ReturnType<typeof entriesOf>>[number]) => e.transactions.map((t) => [t.account.code, Number(t.debitAmount), Number(t.creditAmount)]).sort();

  it.each(['short_pay', 'cash_gap', 'unpaid_term'])('%s: DR 5100, CR 1015', async (type) => {
    const f = await mkFinding(type, { amount: 70 });
    const [e5100, c1015] = [await bal('5100'), await bal('1015')];
    expect((await patch(owner.token, f.id, { status: 'written_off', explanation: 'Partner closed' })).status).toBe(200);
    const entries = await entriesOf(f.id);
    expect(entries).toHaveLength(1);
    expect(lines(entries[0])).toEqual([['1015', 0, 70], ['5100', 70, 0]]);
    expect(await bal('5100')).toBe(e5100 + 70);
    expect(await bal('1015')).toBe(c1015 - 70);
  });

  it.each(['excess_deposit', 'over_pay'])('%s: DR 2040, CR 5100', async (type) => {
    const f = await mkFinding(type, { amount: 30 });
    const [e5100, l2040] = [await bal('5100'), await bal('2040')];
    expect((await patch(owner.token, f.id, { status: 'written_off', explanation: 'Not claimed' })).status).toBe(200);
    const entries = await entriesOf(f.id);
    expect(entries).toHaveLength(1);
    expect(lines(entries[0])).toEqual([['2040', 30, 0], ['5100', 0, 30]]);
    // the liability falls, the expense falls
    expect(await bal('2040')).toBe(l2040 - 30);
    expect(await bal('5100')).toBe(e5100 - 30);
  });

  it('the trial balance stays in balance after write-offs of both kinds', async () => {
    const rows = await prismaBase.accountTransaction.findMany({ where: { tenantId, journalEntry: { sourceType: 'finding_writeoff' } } });
    expect(rows.length).toBeGreaterThan(0);
    const sum = (k: 'debitAmount' | 'creditAmount') => rows.reduce((s, r) => s + Number(r[k]), 0);
    expect(sum('debitAmount')).toBe(sum('creditAmount'));
    const all = await prismaBase.accountTransaction.findMany({ where: { tenantId } });
    expect(all.reduce((s, r) => s + Number(r.debitAmount) - Number(r.creditAmount), 0)).toBeCloseTo(0, 4);
  });

  it('a type with no ledger amount, or an amount of 0, posts nothing', async () => {
    const noLedger = await mkFinding('fee_rule_missing', { amount: 50 });
    const zero = await mkFinding('short_pay', { amount: 0 });
    const none = await mkFinding('short_pay', { amount: null });
    for (const f of [noLedger, zero, none]) {
      expect((await patch(owner.token, f.id, { status: 'written_off', explanation: 'x' })).status).toBe(200);
      expect(await entriesOf(f.id)).toHaveLength(0);
    }
  });

  it('a repeat write-off posts once, and a non-owner is denied and posts nothing', async () => {
    const f = await mkFinding('short_pay', { amount: 20 });
    expect((await patch(clerk.token, f.id, { status: 'written_off', explanation: 'lost' })).status).toBe(403);
    expect(await entriesOf(f.id)).toHaveLength(0);
    const [a, b] = await Promise.all([
      patch(owner.token, f.id, { status: 'written_off', explanation: 'A' }),
      patch(owner.token, f.id, { status: 'written_off', explanation: 'B' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await patch(owner.token, f.id, { status: 'written_off', explanation: 'again' }).then((r) => r.status)).toBe(409);
    expect(await entriesOf(f.id)).toHaveLength(1);
  });

  it('a manual void of a write-off entry is refused, and the entry stays posted', async () => {
    const f = await mkFinding('short_pay', { amount: 15 });
    await patch(owner.token, f.id, { status: 'written_off', explanation: 'lost' });
    const [entry] = await entriesOf(f.id);
    const res = await request(app).post(`/api/gl/journal-entries/${entry.id}/void`).set(bearer(owner.token)).send({ voidReason: 'Trying' });
    expect(res.status).toBe(400);
    expect(res.body.code ?? res.body.errorCode).toBe('GL_ENTRY_NOT_MANUAL');
    expect((await prismaBase.journalEntry.findUniqueOrThrow({ where: { id: entry.id } })).isVoided).toBe(false);
  });

  it('an explained Finding posts nothing', async () => {
    const f = await mkFinding('short_pay', { amount: 20 });
    await patch(owner.token, f.id, { status: 'explained', explanation: 'paid later' });
    expect(await entriesOf(f.id)).toHaveLength(0);
  });
});
