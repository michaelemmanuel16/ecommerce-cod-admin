/**
 * M12-T15: the fixes of the security audit.
 *  F1 order_update is a money tool (its own switch, edit_orders, cannot be freed; the status switch can); the Legacy role still runs orders_update_status at once (D6)
 *  F2 only Owner, Admin and Manager role holders may decide an action in the app, on top of the tool's cell (D3)
 *  F3 a write on mcp with no role is refused (also in aiActionGate.test.ts)
 *  F4 stored input is redacted, and ended actions are deleted after the audit retention
 *  F6 the status preview names the date, the workflows and the note
 *  F9 a key holds at most 50 open proposals
 *  F11 Confirm all skips money and stock
 *  F13 the audit row of a confirmed run names the confirmer
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { getTool, runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { generateAccessToken } from '../../utils/jwt';
import { expireAiActions } from '../../services/aiActionService';
import { runInTenant } from '../../utils/tenantContext';
import { AUDIT_RETENTION_DAYS } from '../../services/auditService';
import { MAX_OPEN_PROPOSALS } from '../../services/aiActionStore';
import { lockedSwitchKeys } from '../../services/confirmLockService';
import { switchKeyOfTool } from '../../config/roleToolRules';
import { createTwoTenants, mkUser, TwoTenants } from './helpers/twoTenants';
import { agentOf, roleByName } from './helpers/aiAgent';
import { bearer } from './helpers/superAdminToken';
import { legacyContext } from './helpers/directWrite';

jest.setTimeout(120_000);

let pair: TwoTenants;
let ownerToken: string;
let manager: { id: number; token: string };
let rep: { id: number; token: string };
let seq = 0;

const A = () => pair.a.id;
const get = (token: string, url: string) => request(app).get(url).set(bearer(token));
const post = (token: string, url: string, body: object = {}) => request(app).post(url).set(bearer(token)).send(body);
const rowOf = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });

async function assignRole(roleName: string, userId: number) {
  const role = await prismaBase.role.findFirstOrThrow({ where: { tenantId: A(), name: roleName } });
  await prismaBase.roleAssignment.create({ data: { tenantId: A(), roleId: role.id, holderId: userId, fromDate: new Date() } });
}

/** A new order of tenant A. Pending orders may have their total edited. */
async function newOrder(status: string = 'pending_confirmation') {
  return (await prismaBase.order.create({
    data: {
      customerId: pair.a.ids.customer, customerRepId: pair.a.users.salesRep.id, status: status as never, subtotal: '10', shippingCost: 0, totalAmount: '10', codAmount: '10',
      deliveryAddress: 'x', deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId: A(),
    },
  })).id;
}

/** An Admin agent proposes an order_update (a note, or a total: money). */
async function proposeUpdate(orderId: number, fields: Record<string, unknown> = { notes: 'cso note' }) {
  const who = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Admin' });
  const res = await runTool('order_update', { orderId, ...fields }, who.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${(res as { error?: string }).error}`);
  return { ...who, actionId: res.actionId };
}

beforeAll(async () => {
  pair = await createTwoTenants('aicso');
  // D10 (2026-11-30): status is free by default, so these tests turn the Stock keeper confirm back on to get proposals
  await prismaBase.role.updateMany({ where: { tenantId: A(), name: 'Stock keeper' }, data: { confirmFreeTools: [] } });
  ownerToken = generateAccessToken({ id: pair.a.ids.ownerUser, email: 'owner', role: 'super_admin', tenantId: A() });
  manager = await mkUser(A(), 'mgr', 'manager');
  await assignRole('Manager', manager.id);
  rep = await mkUser(A(), 'rep', 'sales_rep');
  await assignRole('Call rep', rep.id);
}, 120_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

beforeEach(async () => {
  await prismaBase.aiAction.updateMany({ where: { tenantId: A(), status: 'proposed' }, data: { status: 'rejected', finishedAt: new Date() } });
});

describe('F1: order_update is a money tool', () => {
  it('is flagged money, so its own switch (edit_orders) is locked on "Needs confirm" and the status switch is not', async () => {
    expect(getTool('order_update')!.money).toBe(true);
    expect(getTool('orders_update_status')!.money).toBe(false);
    expect(switchKeyOfTool('order_update')).toBe('edit_orders');
    expect(switchKeyOfTool('orders_update_status')).toBe('update_order_status');
    const locked = await lockedSwitchKeys();
    expect(locked.has('edit_orders')).toBe(true);
    expect(locked.has('update_order_status')).toBe(false);
  });

  it('a custom role with update_order_status free runs orders_update_status at once, and order_update with a new total is still "proposed" with nothing changed', async () => {
    const admin = await roleByName(A(), 'Admin');
    const custom = await prismaBase.role.create({
      data: { tenantId: A(), name: 'Custom status free', presetRole: 'admin', permissions: admin.permissions as object, confirmFreeTools: ['update_order_status'] },
    });
    const { ctx } = await agentOf(A(), { slug: `cso-${seq++}`, roleId: custom.id });
    const statusId = await newOrder('confirmed');
    const status = await runTool('orders_update_status', { orderId: statusId, status: 'preparing' }, ctx);
    expect(status).toMatchObject({ status: 'ok', data: { updated: true, newStatus: 'preparing' } });
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: statusId } })).status).toBe('preparing');

    const id = await newOrder();
    const res = await runTool('order_update', { orderId: id, totalAmount: '99' }, ctx);
    expect(res.status).toBe('proposed');
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id } })).totalAmount.toString()).toBe('10');
  });

  it('the role screen setting: update_order_status can be freed, edit_orders cannot (LOCKED_TOOL)', async () => {
    const role = await post(ownerToken, '/api/roles', { name: 'Free try', copyToolsFromRoleId: pair.a.ids.adminRole });
    const url = `/api/roles/${role.body.role.id}/confirm-free`;
    const bad = await request(app).put(url).set(bearer(ownerToken)).send({ tools: ['edit_orders'] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('LOCKED_TOOL');
    const ok = await request(app).put(url).set(bearer(ownerToken)).send({ tools: ['update_order_status'] });
    expect(ok.status).toBe(200);
    expect(ok.body.confirmFreeTools).toEqual(['update_order_status']);
  });

  it('D6 holds: the Legacy MCP role runs orders_update_status at once, with no confirm', async () => {
    const id = await newOrder('confirmed');
    const res = await runTool('orders_update_status', { orderId: id, status: 'preparing' }, await legacyContext(A()));
    expect(res).toMatchObject({ status: 'ok', data: { updated: true, newStatus: 'preparing' } });
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id } })).status).toBe('preparing');
  });
});

describe('F2: who may decide in the app', () => {
  it('a sales rep with orders:update cannot list or decide an order_update action; a Manager with the cell can', async () => {
    const id = await newOrder();
    const { actionId } = await proposeUpdate(id);

    expect((await get(rep.token, '/api/ai-actions')).body.actions.some((a: any) => a.actionId === actionId)).toBe(false);
    expect((await post(rep.token, `/api/ai-actions/${actionId}/confirm`)).status).toBe(403);
    expect((await post(rep.token, `/api/ai-actions/${actionId}/reject`)).status).toBe(403);
    expect((await post(rep.token, '/api/ai-actions/confirm-all')).body).toMatchObject({ done: [], failed: [], skipped: [] });
    expect((await rowOf(actionId)).status).toBe('proposed');

    expect((await get(manager.token, '/api/ai-actions')).body.actions.some((a: any) => a.actionId === actionId)).toBe(true);
    const ok = await post(manager.token, `/api/ai-actions/${actionId}/confirm`);
    expect(ok.status).toBe(200);
    expect(await rowOf(actionId)).toMatchObject({ status: 'done', confirmerId: manager.id });
  });
});

describe('F4: stored data', () => {
  it('refuses to save a proposal whose input holds a secret-looking value, so the confirm never runs something else', async () => {
    const id = await newOrder();
    const who = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Admin' });
    const before = await prismaBase.aiAction.count({ where: { tenantId: A() } });
    const res = await runTool('order_update', { orderId: id, notes: `token ${'a1'.repeat(20)}` }, who.ctx);
    expect(res).toMatchObject({ status: 'error', error: expect.stringContaining('looks like a secret') });
    expect(await prismaBase.aiAction.count({ where: { tenantId: A() } })).toBe(before);
  });

  it('a normal input is stored as it was sent', async () => {
    const id = await newOrder();
    const { actionId } = await proposeUpdate(id, { notes: 'Call before noon', deliveryArea: 'Osu' });
    expect((await rowOf(actionId)).input).toEqual({ orderId: id, notes: 'Call before noon', deliveryArea: 'Osu' });
  });

  it('the hourly sweep deletes ended actions older than the audit retention, and nothing else', async () => {
    const who = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Admin' });
    const old = new Date(Date.now() - (AUDIT_RETENTION_DAYS + 5) * 24 * 3600 * 1000);
    const base = { tenantId: A(), tool: 'order_update', input: {}, preview: {}, staleKey: {}, proposerId: who.ctx.actorId, keyId: who.keyId, roleId: who.ctx.roleId, channel: 'mcp' as const };
    const mk = (status: string, createdAt: Date) => prismaBase.aiAction.create({ data: { ...base, status: status as never, createdAt, finishedAt: createdAt } });
    const [oldDone, oldFailed, oldRejected, oldExpired, recentDone] = await Promise.all([
      mk('done', old), mk('failed', old), mk('rejected', old), mk('expired', old), mk('done', new Date()),
    ]);
    const oldProposed = await prismaBase.aiAction.create({ data: { ...base, status: 'proposed', createdAt: old } });
    const audit = await prismaBase.auditLog.create({ data: { tenantId: A(), action: 'tool_call', resource: 'tool', aiActionId: oldDone.id, metadata: {} } });

    const res = await runInTenant(A(), () => expireAiActions());
    expect(res.purged).toBeGreaterThanOrEqual(4);
    const left = await prismaBase.aiAction.findMany({ where: { id: { in: [oldDone.id, oldFailed.id, oldRejected.id, oldExpired.id, recentDone.id, oldProposed.id] } }, select: { id: true } });
    // The old proposed one is expired by the same sweep, and as it is older than the retention it goes with the rest
    expect(oldProposed.id).toBeTruthy();
    expect(left.map((r) => r.id)).toEqual([recentDone.id]);
    expect((await prismaBase.auditLog.findUniqueOrThrow({ where: { id: audit.id } })).aiActionId).toBeNull();
  });
});

describe('F6: the status preview shows everything the call does', () => {
  it('names the delivery date, the forced workflows and the note in the summary and in "after"', async () => {
    const id = await newOrder('out_for_delivery');
    const who = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Admin' });
    const res = await runTool('orders_update_status', { orderId: id, status: 'delivered', deliveryDate: '2026-11-20', runWorkflows: true, notes: 'Signed by Ama' }, who.ctx);
    expect(res.status).toBe('proposed');
    const { preview } = res as { preview: { summary: string; after: Record<string, unknown> } };
    expect(preview.summary).toContain('delivered on 2026-11-20');
    expect(preview.summary).toContain('runs order workflows');
    expect(preview.summary).toContain('Signed by Ama');
    expect(preview.after).toMatchObject({ Status: 'Delivered', 'Delivery date': '2026-11-20', 'Run workflows': 'Yes', Notes: 'Signed by Ama' });
    // A plain move shows none of them
    const plain = await runTool('orders_update_status', { orderId: id, status: 'failed_delivery' }, who.ctx);
    expect((plain as { preview: { after: object } }).preview.after).not.toHaveProperty('Delivery date');
  });
});

describe('F9: open proposals per key', () => {
  it('refuses the 51st proposal of a key with a clear message, and another key is not affected', async () => {
    const who = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Stock keeper' });
    const other = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Stock keeper' });
    const id = await newOrder('confirmed');
    const rows = Array.from({ length: MAX_OPEN_PROPOSALS }, (_, i) => ({
      tenantId: A(), tool: 'orders_update_status', input: { orderId: id, status: 'preparing' }, preview: { summary: `Row ${i}` }, staleKey: {},
      proposerId: who.ctx.actorId, keyId: who.keyId, roleId: who.ctx.roleId, channel: 'mcp' as const,
    }));
    await prismaBase.aiAction.createMany({ data: rows });

    const res = await runTool('orders_update_status', { orderId: id, status: 'preparing' }, who.ctx);
    expect(res).toMatchObject({ status: 'error', error: 'This key has 50 changes waiting. Confirm or reject some first.' });
    expect(await prismaBase.aiAction.count({ where: { keyId: who.keyId, status: 'proposed' } })).toBe(MAX_OPEN_PROPOSALS);
    expect((await runTool('orders_update_status', { orderId: id, status: 'preparing' }, other.ctx)).status).toBe('proposed');

    // One less waiting: it fits again
    await prismaBase.aiAction.updateMany({ where: { keyId: who.keyId }, data: { status: 'rejected', finishedAt: new Date() } });
    expect((await runTool('orders_update_status', { orderId: id, status: 'preparing' }, who.ctx)).status).toBe('proposed');
  });
});

describe('F11 and F13: Confirm all and the confirmer in the audit row', () => {
  it('Confirm all runs the plain change, skips the money one with the reason, and leaves it waiting', async () => {
    const statusId = await newOrder('confirmed');
    const moneyId = await newOrder();
    const who = await agentOf(A(), { slug: `cso-${seq++}`, roleName: 'Admin' });
    const plainRes = await runTool('orders_update_status', { orderId: statusId, status: 'preparing' }, who.ctx);
    if (plainRes.status !== 'proposed') throw new Error('expected proposed');
    const plain = { actionId: plainRes.actionId };
    const money = await proposeUpdate(moneyId, { totalAmount: '55' });

    const res = await post(ownerToken, '/api/ai-actions/confirm-all');
    expect(res.status).toBe(200);
    expect(res.body.done.map((d: any) => d.actionId)).toEqual([plain.actionId]);
    expect(res.body.skipped).toEqual([{ actionId: money.actionId, summary: expect.any(String), reason: 'Money and stock changes are confirmed one by one.' }]);
    expect(res.body.remaining).toBe(0);
    expect((await rowOf(money.actionId)).status).toBe('proposed');
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: moneyId } })).totalAmount.toString()).toBe('10');

    // One by one it works, and the audit row of the run names who confirmed and where
    const one = await post(ownerToken, `/api/ai-actions/${money.actionId}/confirm`);
    expect(one.status).toBe(200);
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: moneyId } })).totalAmount.toString()).toBe('55');
    const audit = await prismaBase.auditLog.findFirstOrThrow({ where: { aiActionId: money.actionId, resourceId: 'order_update', 'metadata': { path: ['status'], equals: 'ok' } } });
    expect(audit.metadata).toMatchObject({ confirmerId: pair.a.ids.ownerUser, confirmChannel: 'app' });
  });
});
