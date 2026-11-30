/**
 * M12-T02: confirm runs a stored proposal once, only if the data is unchanged, as the agent that proposed it. Covers: the happy
 * path with the audit row (before, after, aiActionId), two confirms at once, a stale proposal, a handler error, expiry and the stuck
 * sweep (the job function called directly), a cross-tenant id, a revoked or expired key, access read again at confirm, reject.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import orderService from '../../services/orderService';
import { AppError } from '../../middleware/errorHandler';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { confirm, reject, STALE_REASON, STUCK_REASON } from '../../services/aiActionService';
import { processExpireAiActions } from '../../queues/aiActionQueue';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf, roleByName } from './helpers/aiAgent';

jest.setTimeout(90_000);

let pair: TwoTenants;
let orderId: number;
let ownerUserId: number;
let seq = 0;

const APP = () => ({ id: ownerUserId, channel: 'app' as const });
const setOrder = (status: string) => prismaBase.order.update({ where: { id: orderId }, data: { status: status as never } });
const statusOfOrder = async () => (await prismaBase.order.findUniqueOrThrow({ where: { id: orderId } })).status;
const rowOf = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });
const HOUR = 3_600_000;

/** A proposal of `orders_update_status` from a fresh Stock keeper key (a non-admin role: proposes). */
async function propose(status: string = 'preparing', opts: { roleId?: number; revokedAt?: Date } = {}) {
  const agent = await agentOf(pair.a.id, { slug: `conf-${seq++}`, ...(opts.roleId ? { roleId: opts.roleId } : { roleName: 'Stock keeper' }) });
  const res = await runTool('orders_update_status', { orderId, status }, agent.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}`);
  return { ...agent, actionId: res.actionId };
}

beforeAll(async () => {
  pair = await createTwoTenants('aiconf');
  orderId = pair.a.ids.order;
  ownerUserId = pair.a.ids.ownerUser;
  // D10 (2026-11-30): status is free by default, so these tests turn the Stock keeper confirm back on to get proposals
  await prismaBase.role.updateMany({ where: { tenantId: pair.a.id, name: 'Stock keeper' }, data: { confirmFreeTools: [] } });
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

beforeEach(async () => {
  await setOrder('confirmed');
});

describe('confirm', () => {
  it('runs the stored change as the proposer, once, and the audit row carries before, after and the action id', async () => {
    const { actionId, ctx } = await propose('preparing');
    expect(await statusOfOrder()).toBe('confirmed');

    const res = await confirm(pair.a.id, actionId, APP());
    expect(res).toMatchObject({ actionId, status: 'done', data: { updated: true, previousStatus: 'confirmed', newStatus: 'preparing' } });
    expect(await statusOfOrder()).toBe('preparing');
    expect(await rowOf(actionId)).toMatchObject({ status: 'done', confirmerId: ownerUserId, confirmChannel: 'app', channel: 'mcp', reason: null });

    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, channel: 'mcp', before: { status: 'confirmed' }, after: { status: 'preparing' } });
  });

  it('two confirms at once run it once; the other gets "already handled"', async () => {
    const { actionId } = await propose('preparing');
    const movesBefore = await prismaBase.orderHistory.count({ where: { orderId, status: 'preparing' } });
    const results = await Promise.allSettled([confirm(pair.a.id, actionId, APP()), confirm(pair.a.id, actionId, APP())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ statusCode: 409, errorCode: 'ALREADY_HANDLED' });
    expect(await prismaBase.orderHistory.count({ where: { orderId, status: 'preparing' } })).toBe(movesBefore + 1);
    expect(await prismaBase.auditLog.count({ where: { aiActionId: actionId, action: 'tool_call', metadata: { path: ['status'], equals: 'ok' } } })).toBe(1);
    await expect(confirm(pair.a.id, actionId, APP())).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a change since the proposal fails it with "This changed. Review again." and runs nothing; failed is final', async () => {
    const { actionId } = await propose('preparing');
    await setOrder('payment_pending');
    const res = await confirm(pair.a.id, actionId, APP());
    expect(res).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await statusOfOrder()).toBe('payment_pending');
    expect(await rowOf(actionId)).toMatchObject({ status: 'failed', reason: STALE_REASON });
    await setOrder('confirmed');
    await expect(confirm(pair.a.id, actionId, APP())).rejects.toMatchObject({ statusCode: 409 });
    expect(await statusOfOrder()).toBe('confirmed');
  });

  it('a handler error ends as failed with the reason', async () => {
    // The preview now runs the state machine (M12-T07), so a move it refuses never becomes a proposal. A handler error at confirm is
    // made here by the service failing after the proposal was saved.
    const { actionId } = await propose('preparing');
    const spy = jest.spyOn(orderService, 'updateOrderStatus').mockRejectedValueOnce(new AppError('The move was refused.', 409));
    const res = await confirm(pair.a.id, actionId, APP());
    spy.mockRestore();
    expect(res.status).toBe('failed');
    expect(res.reason).toBeTruthy();
    expect(await statusOfOrder()).toBe('confirmed');
    expect(await rowOf(actionId)).toMatchObject({ status: 'failed', reason: res.reason });
    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'error']);
  });

  it('a stored input with a planted confirmedActionId is dropped at the re-run', async () => {
    const agent = await agentOf(pair.a.id, { slug: `conf-${seq++}`, roleName: 'Stock keeper' });
    const res = await runTool('orders_update_status', { orderId, status: 'preparing', confirmedActionId: 'x' }, agent.ctx);
    const actionId = (res as any).actionId as string;
    expect((await confirm(pair.a.id, actionId, APP())).status).toBe('done');
  });
});

describe('the key and the access of the proposer', () => {
  it('a revoked key cannot have its proposal confirmed', async () => {
    const { actionId, keyId } = await propose('preparing');
    await prismaBase.mcpApiKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } });
    const res = await confirm(pair.a.id, actionId, APP());
    expect(res).toMatchObject({ status: 'failed', reason: expect.stringContaining('revoked') });
    expect(await statusOfOrder()).toBe('confirmed');
  });

  it('an expired key cannot have its proposal confirmed', async () => {
    const { actionId, keyId } = await propose('preparing');
    await prismaBase.mcpApiKey.update({ where: { id: keyId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await confirm(pair.a.id, actionId, APP())).toMatchObject({ status: 'failed', reason: expect.stringContaining('expired') });
    expect(await statusOfOrder()).toBe('confirmed');
  });

  it('access is read again at confirm: a role that lost the tool cannot run it', async () => {
    const stock = await roleByName(pair.a.id, 'Stock keeper');
    const custom = await prismaBase.role.create({ data: { tenantId: pair.a.id, name: `Temp ${seq++}`, presetRole: 'inventory_manager', permissions: stock.permissions as object } });
    const { actionId } = await propose('preparing', { roleId: custom.id });
    await prismaBase.role.update({ where: { id: custom.id }, data: { permissions: { orders: ['view'] } } });
    const res = await confirm(pair.a.id, actionId, APP());
    expect(res).toMatchObject({ status: 'failed', reason: 'Your role does not include this tool.' });
    expect(await statusOfOrder()).toBe('confirmed');
  });
});

describe('tenant isolation', () => {
  it('tenant B cannot confirm or reject tenant A\'s action: 404, and A can still confirm it', async () => {
    const { actionId } = await propose('preparing');
    await expect(confirm(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    await expect(reject(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(actionId)).status).toBe('proposed');
    expect((await confirm(pair.a.id, actionId, APP())).status).toBe('done');
  });
});

describe('reject', () => {
  it('rejects once, keeps the reason, and a rejected action cannot be confirmed', async () => {
    const { actionId } = await propose('preparing');
    expect(await reject(pair.a.id, actionId, APP(), '  Wrong order  ')).toEqual({ actionId, status: 'rejected' });
    expect(await rowOf(actionId)).toMatchObject({ status: 'rejected', reason: 'Wrong order', confirmerId: ownerUserId });
    await expect(reject(pair.a.id, actionId, APP())).rejects.toMatchObject({ statusCode: 409 });
    await expect(confirm(pair.a.id, actionId, APP())).rejects.toMatchObject({ statusCode: 409 });
    expect(await statusOfOrder()).toBe('confirmed');
  });
});

describe('expiry job and stuck sweep', () => {
  it('proposed older than 24 h -> expired; confirmed older than 15 min -> failed; newer rows stay', async () => {
    const [oldProposed, freshProposed, stuck, freshConfirmed, doneRow] = await Promise.all([
      propose('preparing'), propose('preparing'), propose('preparing'), propose('preparing'), propose('preparing'),
    ]);
    await prismaBase.aiAction.update({ where: { id: oldProposed.actionId }, data: { createdAt: new Date(Date.now() - 25 * HOUR) } });
    await prismaBase.aiAction.update({ where: { id: freshProposed.actionId }, data: { createdAt: new Date(Date.now() - 23 * HOUR) } });
    await prismaBase.aiAction.update({ where: { id: stuck.actionId }, data: { status: 'confirmed', confirmedAt: new Date(Date.now() - 20 * 60_000) } });
    await prismaBase.aiAction.update({ where: { id: freshConfirmed.actionId }, data: { status: 'confirmed', confirmedAt: new Date(Date.now() - 5 * 60_000) } });
    await prismaBase.aiAction.update({ where: { id: doneRow.actionId }, data: { status: 'done', createdAt: new Date(Date.now() - 48 * HOUR) } });

    await processExpireAiActions();

    expect(await rowOf(oldProposed.actionId)).toMatchObject({ status: 'expired' });
    expect(await rowOf(freshProposed.actionId)).toMatchObject({ status: 'proposed' });
    expect(await rowOf(stuck.actionId)).toMatchObject({ status: 'failed', reason: STUCK_REASON });
    expect(await rowOf(freshConfirmed.actionId)).toMatchObject({ status: 'confirmed' });
    expect(await rowOf(doneRow.actionId)).toMatchObject({ status: 'done' });
    // An expired proposal cannot be confirmed.
    await expect(confirm(pair.a.id, oldProposed.actionId, APP())).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a proposal past 24 h that the job has not swept yet still cannot be confirmed; it becomes expired', async () => {
    const { actionId } = await propose('preparing');
    await prismaBase.aiAction.update({ where: { id: actionId }, data: { createdAt: new Date(Date.now() - 25 * HOUR) } });
    await expect(confirm(pair.a.id, actionId, APP())).rejects.toMatchObject({ statusCode: 409, errorCode: 'ACTION_EXPIRED' });
    expect((await rowOf(actionId)).status).toBe('expired');
    expect(await statusOfOrder()).toBe('confirmed');
  });
});
