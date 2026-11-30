/**
 * M12-T08 (and the payout and status previews of T07 that touch cash): collection_verify, deposit_create and the full preview of
 * partner_payout_record. Covers: propose changes nothing, confirm changes once with an audit row (before, after, aiActionId), the
 * preview shows amounts, partner and the effect on cash held, the ledger posts once (two confirms at once), a stale proposal, a
 * repeated reference, tenant B, the money lock, and the Legacy role.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { confirm, STALE_REASON } from '../../services/aiActionService';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { mkCustomer, mkDeliveredOrder, mkPartner, SettlementWorld } from './helpers/settlementFixtures';
import { expectPlainPreview } from './helpers/plainPreview';
import { agentOf } from './helpers/aiAgent';

jest.setTimeout(180_000);

let tenantA: string;
let tenantB: string;
let world: SettlementWorld;
let ownerA: { id: number };
let ownerB: { id: number };
let seq = 0;

const OWNER = () => ({ id: ownerA.id, channel: 'app' as const });
const agent = (roleName: string, tenantId = tenantA) => agentOf(tenantId, { slug: `m12c-cash-${seq++}`, roleName });
const balanceOf = async (partnerId: number) => Number((await prismaBase.agentBalance.findUniqueOrThrow({ where: { agentId: partnerId } })).currentBalance);
const collectionOf = (orderId: number) => prismaBase.agentCollection.findUniqueOrThrow({ where: { orderId } });
const depositEntries = (depositId: number) => prismaBase.journalEntry.count({ where: { tenantId: tenantA, sourceType: 'agent_deposit', sourceId: depositId } });

/** A partner with `n` delivered orders of 200 each: n draft collections and a cash held of n x 200. */
async function mkPartnerWithCash(label: string, n: number) {
  const partner = await mkPartner(tenantA, label);
  const orders: number[] = [];
  for (let i = 0; i < n; i++) orders.push(await mkDeliveredOrder(world, partner.id, 200));
  return { partnerId: partner.id, orders };
}

async function propose(tool: 'collection_verify' | 'deposit_create' | 'partner_payout_record' | 'orders_update_status', input: unknown, roleName = 'Finance clerk') {
  const who = await agent(roleName);
  const res = await runTool(tool, input, who.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${(res as any).error}`);
  expectPlainPreview(tool, res.preview);
  return { ...who, actionId: res.actionId, preview: res.preview };
}

beforeAll(async () => {
  tenantA = (await createTenant('M12c Cash A', { currency: 'GHS' })).id;
  tenantB = (await createTenant('M12c Cash B', { currency: 'GHS' })).id;
  await seedTenantDefaults(tenantA);
  await seedTenantDefaults(tenantB);
  // D10 (2026-11-30): status is free by default, so this file turns the Stock keeper confirm back on to get a proposal
  await prismaBase.role.updateMany({ where: { tenantId: tenantA, name: 'Stock keeper' }, data: { confirmFreeTools: [] } });
  ownerA = await mkUser(tenantA, 'cowner', 'super_admin');
  ownerB = await mkUser(tenantB, 'cowner', 'super_admin');
  world = { tenantId: tenantA, customerId: await mkCustomer(tenantA, `+23324${String(Date.now()).slice(-7)}`), actorId: ownerA.id };
  // Warm up the delivery path once: the first delivery in a cold process can pass the 5 s transaction limit
  await mkDeliveredOrder(world, (await mkPartner(tenantA, 'warm')).id, 10);
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await deleteTenantRows([tenantA, tenantB]);
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('collection_verify', () => {
  it('propose changes nothing; the preview shows the amount, the partner and the cash held before and after', async () => {
    const { partnerId, orders } = await mkPartnerWithCash('cvkofi', 2);
    expect(await balanceOf(partnerId)).toBe(400);
    const c = await collectionOf(orders[0]);
    const { preview, actionId } = await propose('collection_verify', { collectionId: c.id });
    expect(preview.summary).toContain(`Verify collection ${c.id} (order ${orders[0]}) from cvkofi T: GH₵200`);
    expect(preview.summary).toContain('Their cash held goes from GH₵400 to GH₵200');
    expect(preview.before).toEqual({ Status: 'Draft', 'Cash held': 'GH₵400' });
    expect(preview.after).toEqual({ Status: 'Reconciled', 'Cash held': 'GH₵200', Amount: 'GH₵200' });
    expect((await collectionOf(orders[0])).status).toBe('draft');
    expect(await balanceOf(partnerId)).toBe(400);
    expect(await prismaBase.aiAction.findUniqueOrThrow({ where: { id: actionId } })).toMatchObject({ tool: 'collection_verify', status: 'proposed' });
  });

  it('confirm verifies once: cash held down, order reconciled, audit row with before and after, no ledger entry', async () => {
    const { partnerId, orders } = await mkPartnerWithCash('cvesi', 2);
    const c = await collectionOf(orders[0]);
    const entriesBefore = await prismaBase.journalEntry.count({ where: { tenantId: tenantA } });
    const { actionId, ctx } = await propose('collection_verify', { collectionId: c.id });
    const res = await confirm(tenantA, actionId, OWNER());
    expect(res).toMatchObject({ status: 'done', data: { verified: true, collectionId: c.id, status: 'reconciled', cashHeldBefore: '400.00', cashHeldAfter: '200.00' } });
    expect((await collectionOf(orders[0])).status).toBe('reconciled');
    expect(await balanceOf(partnerId)).toBe(200);
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: orders[0] } })).paymentStatus).toBe('reconciled');
    expect(await prismaBase.journalEntry.count({ where: { tenantId: tenantA } })).toBe(entriesBefore);
    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, channel: 'mcp', before: { status: 'draft', cashHeld: '400.00' }, after: { status: 'reconciled', cashHeld: '200.00' } });

    // Two confirms at once on another collection verify it once
    const c2 = await collectionOf(orders[1]);
    const second = await propose('collection_verify', { collectionId: c2.id });
    const results = await Promise.allSettled([confirm(tenantA, second.actionId, OWNER()), confirm(tenantA, second.actionId, OWNER())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await balanceOf(partnerId)).toBe(0);
  });

  it('an already verified collection, an unknown id and a collection above the cash held show in the preview; nothing is saved', async () => {
    const { partnerId, orders } = await mkPartnerWithCash('cvkwame', 1);
    const c = await collectionOf(orders[0]);
    const who = await agent('Finance clerk');
    await prismaBase.agentBalance.update({ where: { agentId: partnerId }, data: { currentBalance: 50 } });
    expect(await runTool('collection_verify', { collectionId: c.id }, who.ctx)).toMatchObject({ status: 'error', error: 'Verification failed: the collection amount exceeds the partner cash held' });
    expect(await runTool('collection_verify', { collectionId: 987654321 }, who.ctx)).toMatchObject({ status: 'error', error: 'Collection record not found' });
    await prismaBase.agentBalance.update({ where: { agentId: partnerId }, data: { currentBalance: 200 } });
    const { actionId } = await propose('collection_verify', { collectionId: c.id });
    expect((await confirm(tenantA, actionId, OWNER())).status).toBe('done');
    expect(await runTool('collection_verify', { collectionId: c.id }, who.ctx)).toMatchObject({ status: 'error', error: 'Already verified' });
    expect(await prismaBase.aiAction.count({ where: { proposerId: who.ctx.actorId } })).toBe(0);
  });

  it('a change to the collection since the proposal fails the confirm with "This changed. Review again."', async () => {
    const { orders } = await mkPartnerWithCash('cvyaw', 1);
    const c = await collectionOf(orders[0]);
    const { actionId } = await propose('collection_verify', { collectionId: c.id });
    await prismaBase.agentCollection.update({ where: { id: c.id }, data: { allocatedAmount: 20 } });
    expect(await confirm(tenantA, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect((await collectionOf(orders[0])).status).toBe('draft');
  });

  it('tenant B cannot see or confirm tenant A\'s collection', async () => {
    const { orders } = await mkPartnerWithCash('cvab', 1);
    const c = await collectionOf(orders[0]);
    const b = await agent('Finance clerk', tenantB);
    expect(await runTool('collection_verify', { collectionId: c.id }, b.ctx)).toMatchObject({ status: 'error', error: 'Collection record not found' });
    const { actionId } = await propose('collection_verify', { collectionId: c.id });
    await expect(confirm(tenantB, actionId, { id: ownerB.id, channel: 'app' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await collectionOf(orders[0])).status).toBe('draft');
  });
});

describe('deposit_create', () => {
  const DEPOSIT = (partnerId: number, extra: Record<string, unknown> = {}) =>
    ({ partnerId, amount: 300, depositMethod: 'bank_transfer', referenceNumber: `DEP-${Date.now()}-${seq++}`, ...extra });

  it('propose records nothing; the preview shows the amount, the partner and the cash held before and after', async () => {
    const { partnerId } = await mkPartnerWithCash('dpkofi', 2);
    const input = DEPOSIT(partnerId);
    const { preview } = await propose('deposit_create', input);
    expect(preview.summary).toContain('Record and verify a bank transfer deposit of GH₵300');
    expect(preview.summary).toContain('from dpkofi T');
    expect(preview.summary).toContain('Their cash held goes from GH₵400 to GH₵100');
    expect(preview.summary).toContain('It clears 1 open collection.');
    expect(preview.before).toEqual({ 'Cash held': 'GH₵400' });
    expect(preview.after).toMatchObject({ Status: 'Verified', 'Cash held': 'GH₵100', 'Covers open collections': 'GH₵300', Excess: 'GH₵0' });
    expect(await prismaBase.agentDeposit.count({ where: { agentId: partnerId } })).toBe(0);
    expect(await balanceOf(partnerId)).toBe(400);
  });

  it('confirm posts the deposit once: cash held down, one ledger entry, audit row with before and after; two confirms at once post once', async () => {
    const { partnerId, orders } = await mkPartnerWithCash('dpesi', 2);
    const input = DEPOSIT(partnerId);
    const { actionId, ctx } = await propose('deposit_create', input);
    const results = await Promise.allSettled([confirm(tenantA, actionId, OWNER()), confirm(tenantA, actionId, OWNER())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });

    const deposits = await prismaBase.agentDeposit.findMany({ where: { agentId: partnerId } });
    expect(deposits).toHaveLength(1);
    expect(deposits[0]).toMatchObject({ status: 'verified', referenceNumber: input.referenceNumber, depositMethod: 'bank_transfer', verifiedById: ctx.actorId });
    expect(Number(deposits[0].amount)).toBe(300);
    expect(await depositEntries(deposits[0].id)).toBe(1);
    expect(await balanceOf(partnerId)).toBe(100);
    // FIFO: the oldest collection is paid in full, the next one in part
    expect((await collectionOf(orders[0])).status).toBe('deposited');
    expect(Number((await collectionOf(orders[1])).allocatedAmount)).toBe(100);

    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, before: { cashHeld: '400.00' }, after: { depositId: deposits[0].id, status: 'verified', cashHeld: '100.00' } });
  });

  it('the same reference, partner and amount again changes nothing and says so; another partner or amount is a 409', async () => {
    const { partnerId } = await mkPartnerWithCash('dpkwame', 2);
    const input = DEPOSIT(partnerId);
    const first = await propose('deposit_create', input);
    const done = await confirm(tenantA, first.actionId, OWNER());
    const depositId = (done.data as any).depositId;

    const again = await propose('deposit_create', input);
    expect(again.preview.summary).toBe(`Deposit "${input.referenceNumber}" from dpkwame T is already recorded (verified). Nothing will change.`);
    expect(await confirm(tenantA, again.actionId, OWNER())).toMatchObject({ status: 'done', data: { created: false, depositId } });
    expect(await prismaBase.agentDeposit.count({ where: { agentId: partnerId } })).toBe(1);
    expect(await depositEntries(depositId)).toBe(1);
    expect(await balanceOf(partnerId)).toBe(100);

    const who = await agent('Finance clerk');
    expect(await runTool('deposit_create', { ...input, amount: 50 }, who.ctx)).toMatchObject({ status: 'error', error: 'A deposit with this reference number already exists' });
  });

  it('an amount above the cash held, an unknown partner and a bad method show in the preview; nothing is saved', async () => {
    const { partnerId } = await mkPartnerWithCash('dpyaw', 1);
    const who = await agent('Finance clerk');
    expect(await runTool('deposit_create', DEPOSIT(partnerId, { amount: 500 }), who.ctx)).toMatchObject({ status: 'error', error: 'The deposit of 500.00 is more than the 200.00 the partner holds' });
    expect(await runTool('deposit_create', DEPOSIT(987654321), who.ctx)).toMatchObject({ status: 'error', error: 'Delivery partner not found' });
    expect((await runTool('deposit_create', DEPOSIT(partnerId, { depositMethod: 'barter' }), who.ctx)).status).toBe('invalid');
    expect(await prismaBase.aiAction.count({ where: { proposerId: who.ctx.actorId } })).toBe(0);
  });

  it('a reference used since the proposal fails the confirm with "This changed. Review again."', async () => {
    const { partnerId } = await mkPartnerWithCash('dpama', 1);
    const input = DEPOSIT(partnerId, { amount: 100 });
    const { actionId } = await propose('deposit_create', input);
    await prismaBase.agentDeposit.create({ data: { tenantId: tenantA, agentId: partnerId, amount: 100, depositDate: new Date(), depositMethod: 'cash', referenceNumber: input.referenceNumber } });
    expect(await confirm(tenantA, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await balanceOf(partnerId)).toBe(200);
  });

  it('tenant B cannot deposit for tenant A\'s partner or confirm its action', async () => {
    const { partnerId } = await mkPartnerWithCash('dpab', 1);
    const b = await agent('Finance clerk', tenantB);
    expect(await runTool('deposit_create', DEPOSIT(partnerId, { amount: 100 }), b.ctx)).toMatchObject({ status: 'error', error: 'Delivery partner not found' });
    const { actionId } = await propose('deposit_create', DEPOSIT(partnerId, { amount: 100 }));
    await expect(confirm(tenantB, actionId, { id: ownerB.id, channel: 'app' })).rejects.toMatchObject({ statusCode: 404 });
    expect(await balanceOf(partnerId)).toBe(200);
  });
});

describe('the money lock and the Legacy role', () => {
  it('both tools are money: a role with the Record payout switch on the no-confirm list still proposes', async () => {
    const { orders } = await mkPartnerWithCash('lockp', 1);
    const c = await collectionOf(orders[0]);
    const clerk = await prismaBase.role.findFirstOrThrow({ where: { tenantId: tenantA, name: 'Finance clerk' } });
    await prismaBase.role.update({ where: { id: clerk.id }, data: { confirmFreeTools: ['record_payout'] } });
    try {
      const who = await agent('Finance clerk');
      expect((await runTool('collection_verify', { collectionId: c.id }, who.ctx)).status).toBe('proposed');
    } finally {
      await prismaBase.role.update({ where: { id: clerk.id }, data: { confirmFreeTools: [] } });
    }
  });

  it('Legacy MCP and Stock keeper (no payouts cell) are denied; the Owner role proposes', async () => {
    const legacy = await agent('Legacy MCP (14 tools)');
    const keeper = await agent('Stock keeper');
    const owner = await agent('Owner');
    const input = { collectionId: 987654321 };
    expect((await runTool('collection_verify', input, legacy.ctx)).status).toBe('denied');
    expect((await runTool('deposit_create', { partnerId: 1, amount: 10, depositMethod: 'cash', referenceNumber: 'X' }, legacy.ctx)).status).toBe('denied');
    expect((await runTool('collection_verify', input, keeper.ctx)).status).toBe('denied');
    // The Owner role is an Admin agent (always proposes) but the unknown collection stops the proposal in the preview
    expect(await runTool('collection_verify', input, owner.ctx)).toMatchObject({ status: 'error', error: 'Collection record not found' });
  });
});

describe('partner_payout_record: the full preview', () => {
  it('shows matched and unmatched lines with amounts; confirm records it; a repeat says recorded before', async () => {
    const { partnerId, orders } = await mkPartnerWithCash('pvkofi', 2);
    const input = {
      partnerId, payoutDate: '2026-11-20', payoutAmount: 200, reference: `PV-${Date.now()}`,
      lines: [
        { externalOrderRef: `#${orders[0]}`, orderId: orders[0], expAmount: 200, charge: 0 },
        { externalOrderRef: 'NOPE-1', expAmount: 200, charge: 0 },
      ],
    };
    const { preview, actionId } = await propose('partner_payout_record', input);
    expect(preview.summary).toContain('from pvkofi T: GH₵200');
    expect(preview.summary).toContain('1 of 2 lines match an order (net GH₵200');
    expect(preview.summary).toContain('1 do not (net GH₵200');
    // The open cash of the orders the lines match (one of the two)
    expect(preview.before).toEqual({ 'Open cash on the matched orders': 'GH₵200' });
    // The lines show as counts (the owner reads the summary for the detail); ids and the partner's raw refs stay out of the card
    expect(preview.after).toMatchObject({
      'Matched lines': '1', 'Unmatched lines': '1', 'Matched net': 'GH₵200', 'Unmatched net': 'GH₵200', 'Applied to collections': 'GH₵200', 'Held as unapplied': 'GH₵0',
    });
    expect(await prismaBase.partnerSettlement.count({ where: { partnerId } })).toBe(0);
    expect(await balanceOf(partnerId)).toBe(400);

    expect((await confirm(tenantA, actionId, OWNER())).status).toBe('done');
    expect(await prismaBase.partnerSettlement.count({ where: { partnerId } })).toBe(1);
    const again = await propose('partner_payout_record', input);
    expect(again.preview.summary).toBe(`Payout "${input.reference}" from pvkofi T was recorded before. Recording it again changes nothing.`);
  });

  it('a line that matched an open order and no longer does makes the proposal stale', async () => {
    const { partnerId, orders } = await mkPartnerWithCash('pvesi', 1);
    const input = {
      partnerId, payoutDate: '2026-11-20', payoutAmount: 200, reference: `PV-${Date.now()}-b`,
      lines: [{ externalOrderRef: `#${orders[0]}`, orderId: orders[0], expAmount: 200, charge: 0 }],
    };
    const { actionId } = await propose('partner_payout_record', input);
    await prismaBase.agentCollection.update({ where: { orderId: orders[0] }, data: { status: 'reconciled' } });
    expect(await confirm(tenantA, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await prismaBase.partnerSettlement.count({ where: { partnerId } })).toBe(0);
  });

  it('refuses a wrong partner and a wrong currency (error) in the preview', async () => {
    const who = await agent('Finance clerk');
    const line = [{ externalOrderRef: '1', expAmount: 10 }];
    const base = { payoutDate: '2026-11-20', payoutAmount: 10, reference: `PV-${Date.now()}-c`, lines: line };
    // An unknown partner is an error in the preview (same 404 as the route); nothing is saved
    const before = await prismaBase.aiAction.count({ where: { tenantId: tenantA, proposerId: who.ctx.actorId } });
    expect(await runTool('partner_payout_record', { ...base, partnerId: 987654321 }, who.ctx)).toMatchObject({ status: 'error', error: 'Delivery partner not found' });
    expect(await prismaBase.aiAction.count({ where: { tenantId: tenantA, proposerId: who.ctx.actorId } })).toBe(before);
    expect(await runTool('partner_payout_record', { ...base, partnerId: 1, currency: 'USD' }, who.ctx)).toMatchObject({ status: 'error', error: expect.stringContaining('A payout in USD cannot be recorded') });
  });
});

describe('orders_update_status: the accounting effect of leaving delivered', () => {
  it('says the revenue entry is reversed and the stock goes back', async () => {
    const partner = await mkPartner(tenantA, 'rvkofi');
    const orderId = await mkDeliveredOrder(world, partner.id, 200);
    const { preview } = await propose('orders_update_status', { orderId, status: 'returned' }, 'Stock keeper');
    expect(preview.summary).toBe(`Move order ${orderId} from delivered to returned. Reverses the GH₵200 revenue entry and puts the stock back.`);
    expect(preview.after).toEqual({ Status: 'Returned' });
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('delivered');
  });
});
