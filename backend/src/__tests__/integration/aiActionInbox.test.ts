/**
 * M12-T11: the Inbox side of AiActions. Covers: one "AI action waiting" item per Owner, Admin and Manager role holder (a rep, a Marketing
 * holder and another tenant get none); an Admin agent's proposal makes none; the items close when the action ends (confirm, reject,
 * expiry, failure); the routes (list, confirm, reject, confirm all) with the permission cell of the tool (403), Confirm all with one failing
 * item, the cap of 50 per request, and tenant isolation.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { runInTenant } from '../../utils/tenantContext';
import { generateAccessToken } from '../../utils/jwt';
import { expireAiActions } from '../../services/aiActionService';
import { announceProposal } from '../../services/aiActionInbox';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { createTwoTenants, mkUser, TwoTenants } from './helpers/twoTenants';
import { agentOf } from './helpers/aiAgent';
import { setRoleGrid } from './helpers/roleGrid';

jest.setTimeout(120_000);

let pair: TwoTenants;
let orderId: number;
let ownerToken: string;
let ownerId: number;
let adminToken: string;
let adminId: number;
let manager: { id: number; token: string };
let marketing: { id: number; token: string };
let rep: { id: number; token: string };
let ownerB: string;
let seq = 0;

const A = () => pair.a.id;
const get = (token: string, url: string) => request(app).get(url).set(bearer(token));
const post = (token: string, url: string, body: object = {}) => request(app).post(url).set(bearer(token)).send(body);
const statusOf = async (id = orderId) => (await prismaBase.order.findUniqueOrThrow({ where: { id } })).status;
const setStatus = (status: string, id = orderId) => prismaBase.order.update({ where: { id }, data: { status: status as never } });
const rowOf = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });
const itemsOf = (actionId: string) =>
  prismaBase.notification.findMany({ where: { tenantId: A(), type: 'ai_action_waiting', data: { path: ['aiActionId'], equals: actionId } }, orderBy: { userId: 'asc' } });

async function assignRole(tenantId: string, roleName: string, userId: number) {
  const role = await prismaBase.role.findFirstOrThrow({ where: { tenantId, name: roleName } });
  await prismaBase.roleAssignment.create({ data: { tenantId, roleId: role.id, holderId: userId, fromDate: new Date() } });
}

/** A non-admin agent (Stock keeper) proposes an order status change. */
async function propose(onOrder = orderId, status = 'preparing') {
  const who = await agentOf(A(), { slug: `inb-${seq++}`, roleName: 'Stock keeper' });
  const res = await runTool('orders_update_status', { orderId: onOrder, status }, who.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}`);
  return { ...who, actionId: res.actionId };
}

/** A new order of tenant A in status confirmed. */
async function newOrder() {
  const o = await prismaBase.order.create({
    data: {
      customerId: pair.a.ids.customer, customerRepId: pair.a.users.salesRep.id, status: 'confirmed', subtotal: '10', shippingCost: 0, totalAmount: '10', codAmount: '10',
      deliveryAddress: 'x', deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId: A(),
    },
  });
  return o.id;
}

beforeAll(async () => {
  pair = await createTwoTenants('aiinbox');
  orderId = pair.a.ids.order;
  // D10 (2026-11-30): status is free by default, so these tests turn the Stock keeper confirm back on to get proposals
  await prismaBase.role.updateMany({ where: { tenantId: A(), name: 'Stock keeper' }, data: { confirmFreeTools: [] } });
  ownerId = pair.a.ids.ownerUser;
  ownerToken = generateAccessToken({ id: ownerId, email: 'owner', role: 'super_admin', tenantId: A() });
  adminId = pair.a.users.admin.id;
  adminToken = pair.a.users.admin.token;
  manager = await mkUser(A(), 'mgr', 'manager');
  await assignRole(A(), 'Manager', manager.id);
  marketing = await mkUser(A(), 'mkt', 'manager');
  await assignRole(A(), 'Marketing', marketing.id);
  rep = await mkUser(A(), 'rep', 'sales_rep');
  await assignRole(A(), 'Call rep', rep.id);
  ownerB = await superAdminToken(pair.b.id, pair.b.slug);
}, 120_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

beforeEach(async () => {
  await setStatus('confirmed');
});

describe('Inbox items', () => {
  it('one item per Owner and Admin holder (the default Manager lacks orders:update_status); a rep, a Marketing holder and another tenant get none', async () => {
    const { actionId, ctx } = await propose();
    const items = await itemsOf(actionId);
    expect(items.map((i) => i.userId).sort()).toEqual([ownerId, adminId].sort());
    expect(items.every((i) => i.kind === 'alert' && i.doneAt === null && i.tenantId === A())).toBe(true);
    expect(items[0]).toMatchObject({ title: 'AI action waiting', actorId: ctx.actorId });
    expect(items[0].data).toMatchObject({
      aiActionId: actionId, tool: 'orders_update_status', summary: expect.stringContaining('preparing'),
      before: expect.anything(), after: expect.anything(), agentName: expect.any(String),
    });
    expect(items.map((i) => i.userId)).not.toContain(marketing.id);
    expect(items.map((i) => i.userId)).not.toContain(rep.id);
    expect(await prismaBase.notification.count({ where: { tenantId: pair.b.id, type: 'ai_action_waiting' } })).toBe(0);
  });

  it('M12-T15: only holders of the tool\'s cell get the item: stock_adjust goes to Owner and Admin, not the default Manager; comment_add still reaches the Manager', async () => {
    const agent = await agentOf(A(), { slug: `inb-${seq++}`, roleName: 'Stock keeper' });
    const announce = async (tool: string) => {
      const actionId = `cell-${tool}-${seq++}`;
      await runInTenant(A(), () => announceProposal(A(), actionId, { tool, preview: { summary: tool }, proposerId: agent.ctx.actorId }));
      return (await itemsOf(actionId)).map((i) => i.userId).sort();
    };
    expect(await announce('stock_adjust')).toEqual([ownerId, adminId].sort());
    expect(await announce('expense_add')).toEqual([ownerId, adminId].sort());
    expect(await announce('comment_add')).toEqual([ownerId, adminId, manager.id].sort());
  });

  it('shows in the Inbox feed of a recipient', async () => {
    const { actionId } = await propose();
    const res = await get(ownerToken, '/api/inbox?view=alerts');
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.event === 'ai_action_waiting' && i.data.aiActionId === actionId);
    expect(item).toMatchObject({ title: 'AI action waiting', kind: 'alert' });
    expect((await get(rep.token, '/api/inbox?view=all')).body.items.some((i: any) => i.event === 'ai_action_waiting')).toBe(false);
  });

  it('an Admin agent makes no Inbox item: the owner confirms in chat', async () => {
    const admin = await agentOf(A(), { slug: `inb-${seq++}`, roleName: 'Admin' });
    const before = await prismaBase.notification.count({ where: { tenantId: A(), type: 'ai_action_waiting' } });
    const res = await runTool('orders_update_status', { orderId, status: 'preparing' }, admin.ctx);
    expect(res.status).toBe('proposed');
    expect(await prismaBase.notification.count({ where: { tenantId: A(), type: 'ai_action_waiting' } })).toBe(before);
  });

  it('the items are done when the action ends: confirmed, rejected, expired or failed', async () => {
    const closed = async (id: string) => (await itemsOf(id)).every((i) => i.doneAt !== null && i.isRead);

    const done = await propose();
    expect((await post(ownerToken, `/api/ai-actions/${done.actionId}/confirm`)).status).toBe(200);
    expect(await closed(done.actionId)).toBe(true);

    await setStatus('confirmed');
    const rejected = await propose();
    expect((await post(adminToken, `/api/ai-actions/${rejected.actionId}/reject`, { reason: 'no' })).status).toBe(200);
    expect(await closed(rejected.actionId)).toBe(true);

    const stale = await propose();
    await setStatus('delivered');
    expect((await post(ownerToken, `/api/ai-actions/${stale.actionId}/confirm`)).body).toMatchObject({ status: 'failed' });
    expect(await closed(stale.actionId)).toBe(true);

    await setStatus('confirmed');
    const old = await propose();
    await prismaBase.aiAction.update({ where: { id: old.actionId }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect((await itemsOf(old.actionId)).some((i) => i.doneAt === null)).toBe(true);
    await runInTenant(A(), () => expireAiActions());
    expect((await rowOf(old.actionId)).status).toBe('expired');
    expect(await closed(old.actionId)).toBe(true);
  });
});

describe('routes', () => {
  it('GET /api/ai-actions lists the waiting actions with the preview and the agent, filtered by status', async () => {
    const { actionId, ctx } = await propose();
    const res = await get(ownerToken, '/api/ai-actions?status=proposed');
    expect(res.status).toBe(200);
    expect(res.body.actions.find((a: any) => a.actionId === actionId)).toMatchObject({
      tool: 'orders_update_status', status: 'proposed', summary: expect.any(String), agent: { id: ctx.actorId }, before: expect.anything(), after: expect.anything(),
    });
    expect(res.body.actions.every((a: any) => a.input === undefined && a.staleKey === undefined)).toBe(true);
    expect((await get(ownerToken, '/api/ai-actions?status=done')).body.actions.some((a: any) => a.actionId === actionId)).toBe(false);
    expect((await get(ownerToken, '/api/ai-actions?status=bogus')).status).toBe(400);
  });

  it('confirm: the signed-in person needs the tool\'s permission cell; a manager without it gets 403 and nothing runs', async () => {
    const { actionId } = await propose();
    const denied = await post(manager.token, `/api/ai-actions/${actionId}/confirm`);
    expect(denied.status).toBe(403);
    expect((await post(rep.token, `/api/ai-actions/${actionId}/confirm`)).status).toBe(403);
    expect((await post(manager.token, `/api/ai-actions/${actionId}/reject`)).status).toBe(403);
    expect((await get(manager.token, '/api/ai-actions')).body.actions.some((a: any) => a.actionId === actionId)).toBe(false);
    expect((await rowOf(actionId)).status).toBe('proposed');
    expect(await statusOf()).toBe('confirmed');

    // The same manager with the cell may confirm
    await setRoleGrid(A(), 'manager', { orders: ['view', 'update', 'bulk_import', 'assign', 'update_status'] });
    try {
      const ok = await post(manager.token, `/api/ai-actions/${actionId}/confirm`);
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ actionId, status: 'done' });
      expect(await rowOf(actionId)).toMatchObject({ status: 'done', confirmerId: manager.id, confirmChannel: 'app' });
      expect(await statusOf()).toBe('preparing');
    } finally {
      await setRoleGrid(A(), 'manager');
    }
  });

  it('confirm by the Owner runs the change once as the agent, with the audit row; a second confirm is 409', async () => {
    const { actionId, ctx } = await propose();
    const res = await post(ownerToken, `/api/ai-actions/${actionId}/confirm`);
    expect(res.status).toBe(200);
    expect(await statusOf()).toBe('preparing');
    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, before: { status: 'confirmed' }, after: { status: 'preparing' } });
    expect((await post(ownerToken, `/api/ai-actions/${actionId}/confirm`)).status).toBe(409);
  });

  it('reject keeps the reason, the agent reads it with ai_action_status, and nothing runs', async () => {
    const { actionId, ctx } = await propose();
    const res = await post(adminToken, `/api/ai-actions/${actionId}/reject`, { reason: 'Customer said no' });
    expect(res.status).toBe(200);
    expect(await rowOf(actionId)).toMatchObject({ status: 'rejected', reason: 'Customer said no', confirmerId: adminId, confirmChannel: 'app' });
    expect(await statusOf()).toBe('confirmed');
    expect(await runTool('ai_action_status', { actionId }, ctx)).toMatchObject({ status: 'ok', data: { status: 'rejected', reason: 'Customer said no' } });
    expect((await post(adminToken, `/api/ai-actions/${actionId}/reject`)).status).toBe(409);
  });

  it('a bad id is 400; a made-up id is 404', async () => {
    expect((await post(ownerToken, '/api/ai-actions/nope/confirm')).status).toBe(400);
    expect((await post(ownerToken, '/api/ai-actions/00000000-0000-0000-0000-000000000000/confirm')).status).toBe(404);
  });

  it('another tenant cannot list, confirm or reject the action (404), and nothing changes', async () => {
    const { actionId } = await propose();
    expect((await get(ownerB, '/api/ai-actions')).body.actions.some((a: any) => a.actionId === actionId)).toBe(false);
    expect((await post(ownerB, `/api/ai-actions/${actionId}/confirm`)).status).toBe(404);
    expect((await post(ownerB, `/api/ai-actions/${actionId}/reject`)).status).toBe(404);
    expect((await post(ownerB, '/api/ai-actions/confirm-all')).body).toMatchObject({ done: [], failed: [], remaining: 0 });
    expect((await rowOf(actionId)).status).toBe('proposed');
    expect(await statusOf()).toBe('confirmed');
  });

  it('requires a sign-in', async () => {
    expect((await request(app).get('/api/ai-actions')).status).toBe(401);
    expect((await request(app).post('/api/ai-actions/confirm-all')).status).toBe(401);
  });
});

describe('POST /api/ai-actions/confirm-all', () => {
  beforeEach(async () => {
    // Each test starts with no waiting action
    await prismaBase.aiAction.updateMany({ where: { tenantId: A(), status: 'proposed' }, data: { status: 'rejected', finishedAt: new Date() } });
  });

  it('one failing item: the others are done and the failure is listed with its reason', async () => {
    const [o1, o2, o3] = [await newOrder(), await newOrder(), await newOrder()];
    const a1 = await propose(o1);
    const a2 = await propose(o2);
    const a3 = await propose(o3);
    await setStatus('delivered', o2); // a2 is stale now

    const res = await post(ownerToken, '/api/ai-actions/confirm-all');
    expect(res.status).toBe(200);
    expect(res.body.done.map((d: any) => d.actionId).sort()).toEqual([a1.actionId, a3.actionId].sort());
    expect(res.body.failed).toEqual([{ actionId: a2.actionId, summary: expect.any(String), reason: 'This changed. Review again.' }]);
    expect(res.body.remaining).toBe(0);
    expect(await statusOf(o1)).toBe('preparing');
    expect(await statusOf(o2)).toBe('delivered');
    expect(await statusOf(o3)).toBe('preparing');
    expect((await rowOf(a2.actionId)).status).toBe('failed');
  });

  it('confirms at most 50 per request and says how many remain; the next request takes the rest', async () => {
    const who = await agentOf(A(), { slug: `inb-${seq++}`, roleName: 'Stock keeper' });
    const rows = Array.from({ length: 52 }, (_, i) => ({
      tenantId: A(), tool: 'orders_update_status', input: { orderId, status: 'preparing' }, preview: { summary: `Row ${i}` }, staleKey: { status: 'nothing-like-it' },
      proposerId: who.ctx.actorId, keyId: who.keyId, roleId: who.ctx.roleId, channel: 'mcp' as const, createdAt: new Date(Date.now() - (60 - i) * 1000),
    }));
    await prismaBase.aiAction.createMany({ data: rows });

    const first = await post(ownerToken, '/api/ai-actions/confirm-all');
    expect(first.status).toBe(200);
    expect(first.body.done.length + first.body.failed.length).toBe(50);
    expect(first.body.remaining).toBe(2);
    // The oldest first
    expect(first.body.failed[0].summary).toBe('Row 0');
    const second = await post(ownerToken, '/api/ai-actions/confirm-all');
    expect(second.body.done.length + second.body.failed.length).toBe(2);
    expect(second.body.remaining).toBe(0);
  });

  it('only touches the actions the person may confirm: a manager without the cell confirms nothing', async () => {
    const a = await propose();
    const res = await post(manager.token, '/api/ai-actions/confirm-all');
    expect(res.body).toEqual({ done: [], failed: [], skipped: [], remaining: 0 });
    expect((await rowOf(a.actionId)).status).toBe('proposed');
    expect(await statusOf()).toBe('confirmed');
  });
});
