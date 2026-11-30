/**
 * M12-T07: order_update, order_assign and the full preview of orders_update_status. Covers: propose changes nothing, confirm changes
 * once with an audit row (before, after, aiActionId), a stale proposal, the service's errors in the preview (nothing saved), the
 * state machine's error in the status preview, the accounting effect on delivered, tenant B, and the Legacy role (no new tools;
 * orders_update_status still runs at once, R6: mcpOrdersUpdateStatus and gate suites cover that).
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { confirm, STALE_REASON } from '../../services/aiActionService';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { expectPlainPreview } from './helpers/plainPreview';
import { agentOf } from './helpers/aiAgent';

jest.setTimeout(120_000);

let pair: TwoTenants;
let seq = 0;

const OWNER = () => ({ id: pair.a.ids.ownerUser, channel: 'app' as const });
const agent = (roleName: string, tenant: 'a' | 'b' = 'a') => agentOf(pair[tenant].id, { slug: `m12c-ord-${seq++}`, roleName });
const rowOf = (id: number) => prismaBase.order.findUniqueOrThrow({ where: { id } });
const proposals = (proposerId: number) => prismaBase.aiAction.count({ where: { proposerId } });

/** A fresh order of tenant A, so a test never depends on another's changes. */
async function mkOrder(extra: Record<string, unknown> = {}) {
  return (await prismaBase.order.create({
    data: {
      customerId: pair.a.ids.customer, status: 'confirmed', subtotal: 100, shippingCost: 0, totalAmount: 100, codAmount: 100,
      deliveryAddress: '5 Test Street', deliveryState: 'Greater Accra', deliveryArea: 'Accra', notes: 'orig', tenantId: pair.a.id, ...extra,
    } as never,
  })).id;
}

async function propose(tool: 'order_update' | 'order_assign' | 'orders_update_status', input: unknown, roleName: string) {
  const who = await agent(roleName);
  const res = await runTool(tool, input, who.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${(res as any).error}`);
  expectPlainPreview(tool, res.preview);
  return { ...who, actionId: res.actionId, preview: res.preview };
}

beforeAll(async () => {
  pair = await createTwoTenants('m12cord');
  // D10 (2026-11-30): status is free by default, so these tests turn the Stock keeper confirm back on to get proposals
  await prismaBase.role.updateMany({ where: { tenantId: pair.a.id, name: 'Stock keeper' }, data: { confirmFreeTools: [] } });
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('order_update', () => {
  it('propose changes nothing; confirm changes it once; the audit row has before, after and the action id', async () => {
    const id = await mkOrder();
    const { actionId, ctx, preview } = await propose('order_update', { orderId: id, notes: 'Call before 5pm', deliveryState: 'Ashanti' }, 'Admin');
    expect(preview.summary).toBe(`Change the delivery state and the notes on order ${id}. The order is confirmed.`);
    expect(preview.before).toEqual({ 'Delivery state': 'Greater Accra', Notes: 'orig' });
    expect(preview.after).toEqual({ 'Delivery state': 'Ashanti', Notes: 'Call before 5pm' });
    expect(await rowOf(id)).toMatchObject({ notes: 'orig', deliveryState: 'Greater Accra' });

    const res = await confirm(pair.a.id, actionId, OWNER());
    expect(res).toMatchObject({ status: 'done', data: { updated: true, orderId: id, changed: ['deliveryState', 'notes'] } });
    expect(await rowOf(id)).toMatchObject({ notes: 'Call before 5pm', deliveryState: 'Ashanti' });
    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, channel: 'mcp', before: { notes: 'orig' }, after: { notes: 'Call before 5pm' } });
    expect((audit[1].metadata as any).targetId).toBe(String(id));
    // The edit itself wrote its own order audit row once
    expect(await prismaBase.auditLog.count({ where: { tenantId: pair.a.id, action: 'update_order', resourceId: String(id) } })).toBe(1);
  });

  it('values that are already the same change nothing and say so', async () => {
    const id = await mkOrder();
    const { actionId, preview } = await propose('order_update', { orderId: id, notes: 'orig' }, 'Admin');
    expect(preview.summary).toBe(`Order ${id}: the values are already the same. No change.`);
    expect(await confirm(pair.a.id, actionId, OWNER())).toMatchObject({ status: 'done', data: { updated: false } });
  });

  it('a change to the order since the proposal fails the confirm with "This changed. Review again."', async () => {
    const id = await mkOrder();
    const { actionId } = await propose('order_update', { orderId: id, notes: 'from the agent' }, 'Admin');
    await prismaBase.order.update({ where: { id }, data: { notes: 'someone else', updatedAt: new Date(Date.now() + 1000) } });
    expect(await confirm(pair.a.id, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect((await rowOf(id)).notes).toBe('someone else');
  });

  it('the edit rules show in the preview and save nothing: a locked field, an unconfirmed total', async () => {
    const delivered = await mkOrder({ status: 'delivered' });
    const open = await mkOrder();
    const who = await agent('Manager');
    expect(await runTool('order_update', { orderId: delivered, deliveryAddress: '9 New Road' }, who.ctx))
      .toMatchObject({ status: 'error', error: 'You cannot change deliveryAddress on an order that is delivered.' });
    expect(await runTool('order_update', { orderId: open, totalAmount: 120 }, who.ctx))
      .toMatchObject({ status: 'error', error: 'The customer confirmed 100.00. The new total is 120.00.' });
    expect(await proposals(who.ctx.actorId)).toBe(0);
    // With the Yes the same change is proposed, and confirm saves the total
    const { actionId } = await propose('order_update', { orderId: open, totalAmount: 120, confirmTotalChange: true }, 'Manager');
    expect((await confirm(pair.a.id, actionId, OWNER())).status).toBe('done');
    expect(Number((await rowOf(open)).totalAmount)).toBe(120);
  });

  it('tenant B cannot edit tenant A\'s order or confirm its action', async () => {
    const id = await mkOrder();
    const b = await agent('Manager', 'b');
    expect(await runTool('order_update', { orderId: id, notes: 'x' }, b.ctx)).toMatchObject({ status: 'error', error: expect.stringMatching(/^Order( \d+)? not found$/) });
    const { actionId } = await propose('order_update', { orderId: id, notes: 'x' }, 'Admin');
    await expect(confirm(pair.b.id, actionId, { id: pair.b.ids.ownerUser, channel: 'app' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(id)).notes).toBe('orig');
  });

  it('a field the route does not allow is dropped by the schema: the status cannot be set here', async () => {
    const id = await mkOrder();
    const who = await agent('Admin');
    const res = await runTool('order_update', { orderId: id, status: 'delivered' }, who.ctx);
    // The unknown key is dropped, so there is nothing to change
    expect(res).toMatchObject({ status: 'proposed', preview: { summary: `Order ${id}: the values are already the same. No change.` } });
    expect((await rowOf(id)).status).toBe('confirmed');
  });
});

describe('order_assign', () => {
  const REP = () => pair.a.users.salesRep.id;
  const AGENT = () => pair.a.users.deliveryAgent.id;
  const historyCount = (id: number, text: string) => prismaBase.orderHistory.count({ where: { orderId: id, notes: { contains: text } } });

  it('propose changes nothing; confirm assigns once; the audit row has before and after', async () => {
    const id = await mkOrder();
    const { actionId, ctx, preview } = await propose('order_assign', { orderId: id, customerRepId: REP(), deliveryAgentId: AGENT() }, 'Manager');
    expect(preview.summary).toContain(`Assign order ${id} to call rep`);
    expect(preview.summary).toContain('and delivery agent');
    expect(await rowOf(id)).toMatchObject({ customerRepId: null, deliveryAgentId: null });

    const res = await confirm(pair.a.id, actionId, OWNER());
    expect(res).toMatchObject({ status: 'done', data: { assigned: true, orderId: id } });
    expect(await rowOf(id)).toMatchObject({ customerRepId: REP(), deliveryAgentId: AGENT() });
    expect(await historyCount(id, 'Customer rep assigned')).toBe(1);
    expect(await historyCount(id, 'Delivery agent assigned')).toBe(1);
    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, before: { customerRep: null, deliveryAgent: null }, after: { customerRep: { id: REP() }, deliveryAgent: { id: AGENT() } } });
  });

  it('assigning the person already on the order changes nothing and says so', async () => {
    const id = await mkOrder({ customerRepId: REP() });
    const { actionId, preview } = await propose('order_assign', { orderId: id, customerRepId: REP() }, 'Manager');
    expect(preview.summary).toContain('(already assigned)');
    expect(await confirm(pair.a.id, actionId, OWNER())).toMatchObject({ status: 'done', data: { assigned: false, message: 'Already assigned; no change made.' } });
    expect(await historyCount(id, 'Customer rep assigned')).toBe(0);
  });

  it('a change since the proposal fails the confirm; a closed order, a blocked agent, a wrong role and no target show in the preview', async () => {
    const id = await mkOrder();
    const { actionId } = await propose('order_assign', { orderId: id, customerRepId: REP() }, 'Manager');
    await prismaBase.order.update({ where: { id }, data: { customerRepId: pair.a.users.admin.id } });
    expect(await confirm(pair.a.id, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });

    const who = await agent('Manager');
    const closed = await mkOrder({ status: 'delivered' });
    expect(await runTool('order_assign', { orderId: closed, deliveryAgentId: AGENT() }, who.ctx)).toMatchObject({ status: 'error', error: 'This order is closed. Its delivery agent cannot change.' });
    expect(await runTool('order_assign', { orderId: id, customerRepId: AGENT() }, who.ctx)).toMatchObject({ status: 'error', error: 'Invalid customer representative' });
    expect(await runTool('order_assign', { orderId: id }, who.ctx)).toMatchObject({ status: 'error', error: 'Send customerRepId, deliveryAgentId or both.' });

    await prismaBase.agentBalance.update({ where: { agentId: AGENT() }, data: { isBlocked: true } });
    try {
      const res = await runTool('order_assign', { orderId: id, deliveryAgentId: AGENT() }, who.ctx);
      expect(res).toMatchObject({ status: 'error', error: expect.stringContaining('is blocked for unpaid cash') });
      // The owner's Yes (confirmBlocked) is proposed
      expect((await runTool('order_assign', { orderId: id, deliveryAgentId: AGENT(), confirmBlocked: true }, who.ctx)).status).toBe('proposed');
    } finally {
      await prismaBase.agentBalance.update({ where: { agentId: AGENT() }, data: { isBlocked: false } });
    }
    expect(await proposals(who.ctx.actorId)).toBe(1);
  });

  it('tenant B cannot assign tenant A\'s order, and tenant B\'s people cannot be put on it', async () => {
    const id = await mkOrder();
    const b = await agent('Manager', 'b');
    expect(await runTool('order_assign', { orderId: id, customerRepId: pair.b.users.salesRep.id }, b.ctx)).toMatchObject({ status: 'error', error: expect.stringMatching(/^Order( \d+)? not found$/) });
    const a = await agent('Manager');
    expect(await runTool('order_assign', { orderId: id, customerRepId: pair.b.users.salesRep.id }, a.ctx)).toMatchObject({ status: 'error', error: 'Customer rep not found' });
    const { actionId } = await propose('order_assign', { orderId: id, customerRepId: REP() }, 'Manager');
    await expect(confirm(pair.b.id, actionId, { id: pair.b.ids.ownerUser, channel: 'app' })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('orders_update_status: the full preview', () => {
  const STATUS = (orderId: number, status: string) => ({ orderId, status });

  it('shows the state machine\'s error and saves nothing', async () => {
    const id = await mkOrder();
    const who = await agent('Stock keeper');
    const res = await runTool('orders_update_status', STATUS(id, 'digital_delivered'), who.ctx);
    expect(res).toMatchObject({ status: 'error', error: 'Only a digital order can move to digital delivered.' });
    expect(await proposals(who.ctx.actorId)).toBe(0);
    expect((await rowOf(id)).status).toBe('confirmed');
  });

  it('shows the accounting effect of delivered: revenue posted, stock out, payment collected', async () => {
    const id = await mkOrder({ deliveryAgentId: pair.a.users.deliveryAgent.id });
    const { preview, actionId } = await propose('orders_update_status', STATUS(id, 'delivered'), 'Stock keeper');
    expect(preview.summary).toBe(`Move order ${id} from confirmed to delivered. Posts revenue of GH₵100 to the ledger and takes the stock out; payment status becomes collected.`);
    expect(preview.after).toEqual({ Status: 'Delivered' });
    expect((await rowOf(id)).status).toBe('confirmed');
    // Confirm runs the move once
    expect((await confirm(pair.a.id, actionId, OWNER())).status).toBe('done');
    expect((await rowOf(id)).status).toBe('delivered');
  });

  it('a move out of delivered says the stock goes back; the same status says no change', async () => {
    const id = await mkOrder({ status: 'delivered', deliveryAgentId: pair.a.users.deliveryAgent.id });
    const back = await propose('orders_update_status', STATUS(id, 'returned'), 'Stock keeper');
    expect(back.preview.summary).toBe(`Move order ${id} from delivered to returned. Puts the stock back.`);
    const same = await propose('orders_update_status', STATUS(id, 'delivered'), 'Stock keeper');
    expect(same.preview.summary).toBe(`Order ${id} is already delivered. No change.`);
  });

  it('a change of the status version since the proposal fails the confirm', async () => {
    const id = await mkOrder();
    const { actionId } = await propose('orders_update_status', STATUS(id, 'preparing'), 'Stock keeper');
    await prismaBase.order.update({ where: { id }, data: { statusVersion: { increment: 1 } } });
    expect(await confirm(pair.a.id, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect((await rowOf(id)).status).toBe('confirmed');
  });

  it('stays unlocked and unchanged for the Legacy role (R6): it runs at once', async () => {
    const id = await mkOrder();
    const legacy = await agent('Legacy MCP (14 tools)');
    expect(await runTool('orders_update_status', STATUS(id, 'preparing'), legacy.ctx)).toMatchObject({ status: 'ok', data: { updated: true, newStatus: 'preparing' } });
  });
});

describe('Legacy MCP never gains the new tools', () => {
  it('order_update and order_assign are denied for the Legacy role', async () => {
    const id = await mkOrder();
    const legacy = await agent('Legacy MCP (14 tools)');
    expect((await runTool('order_update', { orderId: id, notes: 'x' }, legacy.ctx)).status).toBe('denied');
    expect((await runTool('order_assign', { orderId: id, customerRepId: pair.a.users.salesRep.id }, legacy.ctx)).status).toBe('denied');
  });
});
