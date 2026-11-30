/**
 * M12 review fixes (PR #356): order_update refuses an order saved after the proposal even past the stale check, the stuck sweep marks
 * a change that ran as done, the proposal cap holds under parallel calls, a confirm-free key must be a tool the role holds, and a
 * deposit of 0 is refused at input.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runTool, getTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { confirm, expireAiActions, STALE_REASON, STUCK_REASON } from '../../services/aiActionService';
import { MAX_OPEN_PROPOSALS } from '../../services/aiActionStore';
import { runInTenant } from '../../utils/tenantContext';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf } from './helpers/aiAgent';

jest.setTimeout(120_000);

let pair: TwoTenants;
let seq = 0;

const OWNER = () => ({ id: pair.a.ids.ownerUser, channel: 'app' as const });
const orderRow = (id: number) => prismaBase.order.findUniqueOrThrow({ where: { id } });
const actionRow = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });

async function mkOrder() {
  return (await prismaBase.order.create({
    data: {
      customerId: pair.a.ids.customer, status: 'confirmed', subtotal: 100, shippingCost: 0, totalAmount: 100, codAmount: 100,
      deliveryAddress: '5 Test Street', deliveryState: 'Greater Accra', deliveryArea: 'Accra', notes: 'orig', tenantId: pair.a.id,
    } as never,
  })).id;
}

async function proposeUpdate(orderId: number, notes: string, who?: Awaited<ReturnType<typeof agentOf>>) {
  const agent = who ?? await agentOf(pair.a.id, { slug: `rvw-${seq++}`, roleName: 'Admin' });
  const res = await runTool('order_update', { orderId, notes }, agent.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${(res as any).error}`);
  return { agent, actionId: res.actionId };
}

beforeAll(async () => {
  pair = await createTwoTenants('aireview');
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('order_update confirm keeps the proposal version', () => {
  it('an edit that lands after the stale check is refused: the action fails with the stale reason and the edit stays', async () => {
    const id = await mkOrder();
    const { actionId } = await proposeUpdate(id, 'from the agent');
    const saved = (await actionRow(actionId)).staleKey;
    // The order is saved after the proposal, and the confirm's own stale check is made to see the old key (the race window)
    await prismaBase.order.update({ where: { id }, data: { notes: 'someone else', updatedAt: new Date(Date.now() + 1000) } });
    const def = getTool('order_update')!;
    const spy = jest.spyOn(def, 'staleKey').mockResolvedValueOnce(saved);
    try {
      expect(await confirm(pair.a.id, actionId, OWNER())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    } finally {
      spy.mockRestore();
    }
    expect((await orderRow(id)).notes).toBe('someone else');
    expect(await actionRow(actionId)).toMatchObject({ status: 'failed', reason: STALE_REASON });
  });

  it('an unchanged order still confirms', async () => {
    const id = await mkOrder();
    const { actionId } = await proposeUpdate(id, 'from the agent');
    expect(await confirm(pair.a.id, actionId, OWNER())).toMatchObject({ status: 'done', data: { updated: true } });
    expect((await orderRow(id)).notes).toBe('from the agent');
  });
});

describe('order_assign confirm keeps the proposal holders', () => {
  const aiHistory = (id: number) => prismaBase.orderHistory.count({ where: { orderId: id, notes: { contains: 'assigned' } } });

  async function proposeAssign(orderId: number, input: { customerRepId?: number; deliveryAgentId?: number }) {
    const agent = await agentOf(pair.a.id, { slug: `rvw-${seq++}`, roleName: 'Manager' });
    const res = await runTool('order_assign', { orderId, ...input }, agent.ctx);
    if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${(res as any).error}`);
    return res.actionId;
  }

  // The confirm's own stale check is made to see the old key (the race window); only the write itself can catch the change.
  async function confirmPastStaleCheck(actionId: string) {
    const saved = (await actionRow(actionId)).staleKey;
    const spy = jest.spyOn(getTool('order_assign')!, 'staleKey').mockResolvedValueOnce(saved);
    try {
      return await confirm(pair.a.id, actionId, OWNER());
    } finally {
      spy.mockRestore();
    }
  }

  it('a rep changed by someone after the proposal: the action fails with the stale reason, their rep stays, no history row', async () => {
    const id = await mkOrder();
    const actionId = await proposeAssign(id, { customerRepId: pair.a.users.salesRep.id });
    await prismaBase.order.update({ where: { id }, data: { customerRepId: pair.a.users.admin.id } });
    expect(await confirmPastStaleCheck(actionId)).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect((await orderRow(id)).customerRepId).toBe(pair.a.users.admin.id);
    expect(await aiHistory(id)).toBe(0);
  });

  it('a delivery agent changed by someone after the proposal: the action fails with the stale reason, their agent stays, no history row', async () => {
    const id = await mkOrder();
    const actionId = await proposeAssign(id, { deliveryAgentId: pair.a.users.deliveryAgent.id });
    await prismaBase.order.update({ where: { id }, data: { deliveryAgentId: pair.a.users.admin.id } });
    expect(await confirmPastStaleCheck(actionId)).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect((await orderRow(id)).deliveryAgentId).toBe(pair.a.users.admin.id);
    expect(await aiHistory(id)).toBe(0);
  });

  it('rep and agent in one call with the agent stale: nothing is assigned', async () => {
    const id = await mkOrder();
    const actionId = await proposeAssign(id, { customerRepId: pair.a.users.salesRep.id, deliveryAgentId: pair.a.users.deliveryAgent.id });
    await prismaBase.order.update({ where: { id }, data: { deliveryAgentId: pair.a.users.admin.id } });
    expect(await confirmPastStaleCheck(actionId)).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await orderRow(id)).toMatchObject({ customerRepId: null, deliveryAgentId: pair.a.users.admin.id });
    expect(await aiHistory(id)).toBe(0);
  });

  it('an unchanged order still assigns', async () => {
    const id = await mkOrder();
    const actionId = await proposeAssign(id, { customerRepId: pair.a.users.salesRep.id, deliveryAgentId: pair.a.users.deliveryAgent.id });
    expect(await confirm(pair.a.id, actionId, OWNER())).toMatchObject({ status: 'done', data: { assigned: true } });
    expect(await orderRow(id)).toMatchObject({ customerRepId: pair.a.users.salesRep.id, deliveryAgentId: pair.a.users.deliveryAgent.id });
    expect(await aiHistory(id)).toBe(2);
  });
});

describe('stuck sweep', () => {
  it('a confirmed action past 15 min is done when its tool call audit row says ok, failed (may have run) when it has none', async () => {
    const id = await mkOrder();
    const a = await proposeUpdate(id, 'ran');
    const b = await proposeUpdate(id, 'did not run');
    const old = new Date(Date.now() - 20 * 60_000);
    await prismaBase.aiAction.updateMany({ where: { id: { in: [a.actionId, b.actionId] } }, data: { status: 'confirmed', confirmedAt: old } });
    // What runTool writes after a handler that returned: an ok row with the action id (the proposal's own row says `proposed`)
    await prismaBase.auditLog.create({
      data: { tenantId: pair.a.id, userId: a.agent.ctx.actorId, action: 'tool_call', resource: 'tool', resourceId: 'order_update', aiActionId: a.actionId, metadata: { status: 'ok' } },
    });

    await runInTenant(pair.a.id, () => expireAiActions());

    expect(await actionRow(a.actionId)).toMatchObject({ status: 'done', reason: null });
    expect(await actionRow(b.actionId)).toMatchObject({ status: 'failed', reason: STUCK_REASON });
    expect(STUCK_REASON).toContain('may have run');
  });
});

describe('proposal cap', () => {
  it('parallel calls at cap - 1 let only one through', async () => {
    const agent = await agentOf(pair.a.id, { slug: `rvw-cap-${seq++}`, roleName: 'Admin' });
    const id = await mkOrder();
    const first = await runTool('order_update', { orderId: id, notes: 'seed' }, agent.ctx);
    expect(first.status).toBe('proposed');
    const seed = await actionRow((first as any).actionId);
    await prismaBase.aiAction.createMany({
      data: Array.from({ length: MAX_OPEN_PROPOSALS - 2 }, () => ({
        tenantId: pair.a.id, tool: seed.tool, input: seed.input as never, preview: seed.preview as never, staleKey: seed.staleKey as never,
        proposerId: seed.proposerId, keyId: seed.keyId, roleId: seed.roleId, channel: seed.channel,
      })),
    });
    expect(await prismaBase.aiAction.count({ where: { keyId: seed.keyId, status: 'proposed' } })).toBe(MAX_OPEN_PROPOSALS - 1);

    const results = await Promise.all(Array.from({ length: 6 }, (_v, i) => runTool('order_update', { orderId: id, notes: `parallel ${i}` }, agent.ctx)));
    expect(results.filter((r) => r.status === 'proposed')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'error')).toHaveLength(5);
    expect(await prismaBase.aiAction.count({ where: { keyId: seed.keyId, status: 'proposed' } })).toBe(MAX_OPEN_PROPOSALS);
  });
});

describe('confirm-free keys', () => {
  it('a key the role does not hold is refused with 400, and turning a tool off removes it from the list', async () => {
    const token = await superAdminToken(pair.a.id, pair.a.slug);
    const made = await request(app).post('/api/roles').set(bearer(token)).send({ name: 'Review role', copyToolsFromRoleId: pair.a.ids.adminRole });
    expect(made.status).toBe(201);
    const roleId = made.body.role.id as number;
    const tools = made.body.role.tools as string[];
    expect(made.body.role.confirmFreeTools).toContain('update_order_status');

    // Turn the tool off: it leaves the confirm-free list too
    const off = await request(app).put(`/api/roles/${roleId}/tools`).set(bearer(token)).send({ tools: tools.filter((t) => t !== 'update_order_status') });
    expect(off.status).toBe(200);
    expect((await prismaBase.role.findUniqueOrThrow({ where: { id: roleId } })).confirmFreeTools).not.toContain('update_order_status');

    // And a key of a tool that is off cannot be put back on the list
    const ghost = await request(app).put(`/api/roles/${roleId}/confirm-free`).set(bearer(token)).send({ tools: ['update_order_status'] });
    expect(ghost.status).toBe(400);
    expect(ghost.body.code).toBe('TOOL_NOT_HELD');
    expect((await prismaBase.role.findUniqueOrThrow({ where: { id: roleId } })).confirmFreeTools).not.toContain('update_order_status');
  });
});

describe('deposit_create amount', () => {
  it.each(['0', '0.00', '000'])('the string "%s" is refused at input', async (amount) => {
    const agent = await agentOf(pair.a.id, { slug: `rvw-dep-${seq++}`, roleName: 'Finance clerk' });
    const res = await runTool('deposit_create', { partnerId: 1, amount, depositMethod: 'cash', referenceNumber: `Z-${seq}` }, agent.ctx);
    expect(res).toMatchObject({ status: 'invalid', error: expect.stringContaining('amount must be a number above 0') });
  });
});
