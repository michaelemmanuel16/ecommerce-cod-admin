/**
 * M12-T03: who runs a write at once and who waits. One gate in runTool; rows = the role of the key, columns = the tool.
 * Roles: Admin and Owner (Admin agents: always propose, R5), Call rep (comment and reminder switches on the no-confirm list),
 * Legacy MCP (orders status at once, R6), Stock keeper (no list), and a custom role with base role admin (is not an Admin agent).
 * Every agent user has User.role = admin, so a gate that read User.role would run everything.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import { z } from 'zod';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { defineTool, runTool, ToolContext } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf, contextOfKey, roleByName } from './helpers/aiAgent';
import { toolAuditRows } from './helpers/callTool';

jest.setTimeout(90_000);

let pair: TwoTenants;
let ownerToken: string;
let orderId: number;
let writes = 0;

// Tools of batch 1 are not registered yet (M12-T04): ToolDef objects go straight to runTool, as toolRegistry.test does.
const commentAdd = defineTool({
  name: 'comment_add', description: 'test', input: z.object({ text: z.string().max(100) }), kind: 'write',
  handler: async () => { writes++; return { added: true }; },
  preview: (i) => ({ summary: `Comment "${i.text}"` }),
  staleKey: () => ({ v: 1 }),
});
// Destructive tool on the Call rep's no-confirm list: the lock must win.
const destructiveOnFreeList = defineTool({
  name: 'reminder_create', description: 'test', input: z.object({}), kind: 'write', destructive: true,
  handler: async () => { writes++; return { done: true }; },
  preview: () => ({ summary: 'Destroy' }),
  staleKey: () => ({ v: 1 }),
});

const STATUS = { orderId: 0, status: 'preparing' as const };
const PAYOUT = {
  partnerId: 0, payoutDate: '2026-11-01', payoutAmount: 100, reference: 'gate-ref', lines: [{ externalOrderRef: 'x1', expAmount: 100 }],
};

const resetOrder = () => prismaBase.order.update({ where: { id: orderId }, data: { status: 'confirmed' } });
const statusOfOrder = async () => (await prismaBase.order.findUniqueOrThrow({ where: { id: orderId } })).status;

beforeAll(async () => {
  pair = await createTwoTenants('aigate');
  orderId = pair.a.ids.order;
  STATUS.orderId = orderId;
  PAYOUT.partnerId = pair.a.users.deliveryAgent.id;
  ownerToken = await superAdminToken(pair.a.id, pair.a.slug);
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

type Expect = 'ok' | 'proposed' | 'denied';
const CASES: Array<[role: string, tool: 'comment_add' | 'destructive' | 'status' | 'payout', expected: Expect]> = [
  ['Admin', 'comment_add', 'proposed'],
  ['Admin', 'status', 'proposed'],
  ['Admin', 'payout', 'proposed'],
  ['Owner', 'comment_add', 'proposed'],
  ['Owner', 'status', 'proposed'],
  ['Call rep', 'comment_add', 'ok'],
  ['Call rep', 'destructive', 'proposed'],
  ['Call rep', 'status', 'denied'],
  ['Call rep', 'payout', 'denied'],
  ['Legacy MCP (14 tools)', 'status', 'ok'],
  ['Legacy MCP (14 tools)', 'payout', 'denied'],
  ['Legacy MCP (14 tools)', 'comment_add', 'denied'],
  ['Stock keeper', 'status', 'proposed'],
  ['Stock keeper', 'comment_add', 'proposed'],
];

describe('the confirm gate: role x tool', () => {
  it.each(CASES)('%s calling %s -> %s', async (roleName, tool, expected) => {
    await resetOrder();
    const { ctx } = await agentOf(pair.a.id, { slug: `gate-${Math.random().toString(36).slice(2, 8)}`, roleName });
    const before = writes;
    const res = tool === 'comment_add' ? await runTool(commentAdd, { text: 'hi' }, ctx)
      : tool === 'destructive' ? await runTool(destructiveOnFreeList, {}, ctx)
      : tool === 'status' ? await runTool('orders_update_status', STATUS, ctx)
      : await runTool('partner_payout_record', PAYOUT, ctx);
    expect(res.status).toBe(expected);

    if (expected === 'proposed') {
      const proposed = res as Extract<typeof res, { status: 'proposed' }>;
      expect(proposed.preview.summary).toBeTruthy();
      expect(writes).toBe(before);
      if (tool === 'status') expect(await statusOfOrder()).toBe('confirmed');
      const row = await prismaBase.aiAction.findUniqueOrThrow({ where: { id: proposed.actionId } });
      expect(row).toMatchObject({ tenantId: pair.a.id, status: 'proposed', proposerId: ctx.actorId, keyId: ctx.keyId, roleId: ctx.roleId, channel: 'mcp' });
      const audit = await prismaBase.auditLog.findFirstOrThrow({ where: { aiActionId: proposed.actionId } });
      expect(audit.metadata).toMatchObject({ status: 'proposed' });
    }
    if (expected === 'ok' && tool === 'status') expect(await statusOfOrder()).toBe('preparing');
    if (expected === 'ok' && tool === 'comment_add') expect(writes).toBe(before + 1);
  });

  it('a Legacy status call returns what it returned before M12 and changes the order at once', async () => {
    await resetOrder();
    const { ctx } = await agentOf(pair.a.id, { slug: 'gate-legacy', roleName: 'Legacy MCP (14 tools)' });
    const res = await runTool('orders_update_status', STATUS, ctx);
    expect(res).toMatchObject({ status: 'ok', data: { updated: true, orderId, previousStatus: 'confirmed', newStatus: 'preparing' } });
    expect(await prismaBase.aiAction.count({ where: { tenantId: pair.a.id, tool: 'orders_update_status', proposerId: ctx.actorId } })).toBe(0);
  });

  it('a custom role with base role admin is not an Admin agent: its no-confirm list works', async () => {
    const admin = await roleByName(pair.a.id, 'Admin');
    const custom = await prismaBase.role.create({
      data: { tenantId: pair.a.id, name: 'Custom admin', presetRole: 'admin', permissions: admin.permissions as object, confirmFreeTools: ['comment_add'] },
    });
    const { ctx } = await agentOf(pair.a.id, { slug: 'gate-custom', roleId: custom.id });
    // The agent user itself has base role admin, as every agent has.
    expect((await prismaBase.user.findUniqueOrThrow({ where: { id: ctx.actorId } })).role).toBe('admin');
    expect(ctx.access?.confirm).toEqual({ admin: false, free: ['comment_add'] });
    expect((await runTool(commentAdd, { text: 'x' }, ctx)).status).toBe('ok');
    // Money is locked whatever the list says.
    await prismaBase.role.update({ where: { id: custom.id }, data: { confirmFreeTools: ['comment_add', 'record_payout', 'update_order_status'] } });
    const again = await contextOfKey(pair.a.id, (await agentOf(pair.a.id, { slug: 'gate-custom2', roleId: custom.id })).key);
    expect((await runTool('partner_payout_record', PAYOUT, again)).status).toBe('proposed');
    expect((await runTool(destructiveOnFreeList, {}, again)).status).toBe('proposed');
  });

  it('the seeded Admin and Owner roles are Admin agents, no other role is', async () => {
    const admin = (await agentOf(pair.a.id, { slug: 'gate-adm', roleName: 'Admin' })).ctx;
    const owner = (await agentOf(pair.a.id, { slug: 'gate-own', roleName: 'Owner' })).ctx;
    const rep = (await agentOf(pair.a.id, { slug: 'gate-rep', roleName: 'Call rep' })).ctx;
    expect(admin.access?.confirm?.admin).toBe(true);
    expect(owner.access?.confirm?.admin).toBe(true);
    expect(rep.access?.confirm?.admin).toBe(false);
  });

  it('a confirmedActionId in the tool input changes nothing: the call is still proposed', async () => {
    await resetOrder();
    const { ctx } = await agentOf(pair.a.id, { slug: 'gate-marker', roleName: 'Stock keeper' });
    const res = await runTool('orders_update_status', { ...STATUS, confirmedActionId: 'anything', aiActionId: 'x' }, ctx);
    expect(res.status).toBe('proposed');
    expect(await statusOfOrder()).toBe('confirmed');
  });

  it('a made-up confirmedActionId in the context does not run the write either', async () => {
    await resetOrder();
    const { ctx } = await agentOf(pair.a.id, { slug: 'gate-forged', roleName: 'Stock keeper' });
    const res = await runTool('orders_update_status', STATUS, { ...ctx, confirmedActionId: '00000000-0000-0000-0000-000000000000' });
    expect(res.status).toBe('denied');
    expect(await statusOfOrder()).toBe('confirmed');
  });

  it('F3: a write on mcp with no role is refused and runs nothing; a role with no confirm facts is refused too', async () => {
    await resetOrder();
    const ctx: ToolContext = { tenantId: pair.a.id, actorId: pair.a.ids.mcpUser, actorKind: 'ai_agent', roleId: null, channel: 'mcp' };
    const res = await runTool('orders_update_status', STATUS, ctx);
    expect(res).toMatchObject({ status: 'denied' });
    expect(await statusOfOrder()).toBe('confirmed');
    // A role id but facts held without confirm facts (the facts of a caller that did not read the role)
    const { ctx: withRole } = await agentOf(pair.a.id, { slug: 'gate-nofacts', roleName: 'Legacy MCP (14 tools)' });
    const noFacts = await runTool('orders_update_status', STATUS, { ...withRole, access: { baseRole: withRole.access!.baseRole, roleTools: withRole.access!.roleTools } });
    expect(noFacts.status).toBe('denied');
    expect(await statusOfOrder()).toBe('confirmed');
    // A read tool is not a write: no role, no gate
    expect((await runTool('orders_summary', { period: 'month' }, ctx)).status).toBe('ok');
  });

  it('a proposal with a preview that throws saves nothing and shows the message', async () => {
    const { ctx } = await agentOf(pair.a.id, { slug: 'gate-nopreview', roleName: 'Stock keeper' });
    const count = () => prismaBase.aiAction.count({ where: { tenantId: pair.a.id, proposerId: ctx.actorId } });
    const res = await runTool('orders_update_status', { orderId: 987654321, status: 'preparing' }, ctx);
    expect(res).toMatchObject({ status: 'error', error: 'Order 987654321 not found' });
    expect(await count()).toBe(0);
  });

  it('a payout preview for a partner that does not exist is an error and saves no AiAction row', async () => {
    const { ctx } = await agentOf(pair.a.id, { slug: 'gate-nopartner', roleName: 'Admin' });
    const res = await runTool('partner_payout_record', { ...PAYOUT, partnerId: 999999 }, ctx);
    expect(res).toMatchObject({ status: 'error', error: 'Delivery partner not found' });
    expect(await prismaBase.aiAction.count({ where: { tenantId: pair.a.id, proposerId: ctx.actorId } })).toBe(0);
  });

  it('audit rows of proposals are not counted as ok (status proposed)', async () => {
    const rows = await toolAuditRows(pair.a.id, 'orders_update_status');
    expect(rows.some((r) => (r.metadata as any)?.status === 'proposed')).toBe(true);
  });
});

describe('PUT /api/roles/:id/confirm-free', () => {
  const put = (token: string, id: number, tools: unknown) => request(app).put(`/api/roles/${id}/confirm-free`).set(bearer(token)).send({ tools });
  let roleId: number;

  beforeAll(async () => {
    const res = await request(app).post('/api/roles').set(bearer(ownerToken)).send({ name: 'Confirm free role', copyToolsFromRoleId: pair.a.ids.adminRole });
    expect(res.status).toBe(201);
    roleId = res.body.role.id;
  });

  it('refuses a money switch (400) and a read switch, and saves nothing', async () => {
    const money = await put(ownerToken, roleId, ['record_payout']);
    expect(money.status).toBe(400);
    expect(money.body.code).toBe('LOCKED_TOOL');
    expect((await put(ownerToken, roleId, ['view_orders'])).status).toBe(400);
    expect((await put(ownerToken, roleId, ['not_a_switch'])).status).toBe(400);
    expect((await prismaBase.role.findUniqueOrThrow({ where: { id: roleId } })).confirmFreeTools).toEqual([]);
  });

  it('only the Owner may call; system and Owner roles are not edited; another tenant sees 404', async () => {
    expect((await put(pair.a.users.admin.token, roleId, ['comment_add'])).status).toBe(403);
    const legacy = await prismaBase.role.findFirstOrThrow({ where: { tenantId: pair.a.id, isSystem: true } });
    expect((await put(ownerToken, legacy.id, ['comment_add'])).status).toBe(400);
    expect((await put(ownerToken, pair.a.ids.role, ['comment_add'])).status).toBe(400);
    const ownerB = await superAdminToken(pair.b.id, pair.b.slug);
    expect((await put(ownerB, roleId, ['comment_add'])).status).toBe(404);
  });

  it('saves a write switch, writes an audit row, and the next call of a key of the role runs at once', async () => {
    const { key } = await agentOf(pair.a.id, { slug: 'gate-cf', roleId });
    expect((await runTool(commentAdd, { text: 'a' }, await contextOfKey(pair.a.id, key))).status).toBe('proposed');
    const res = await put(ownerToken, roleId, ['comment_add', 'comment_add']);
    expect(res.status).toBe(200);
    expect(res.body.confirmFreeTools).toEqual(['comment_add']);
    expect(await prismaBase.auditLog.count({ where: { tenantId: pair.a.id, action: 'role_confirm_free_update', resourceId: String(roleId) } })).toBe(1);
    expect((await runTool(commentAdd, { text: 'b' }, await contextOfKey(pair.a.id, key))).status).toBe('ok');
  });
});

describe('who may give a key the Admin role', () => {
  it('a signed-in human Owner can; an admin who is not the Owner cannot (mcp-keys and assign routes)', async () => {
    const adminRoleId = pair.a.ids.adminRole;
    const asAdmin = pair.a.users.admin.token;
    expect((await request(app).post('/api/mcp-keys').set(bearer(asAdmin)).send({ label: 'k', roleId: adminRoleId })).status).toBe(403);
    expect((await request(app).post(`/api/roles/${adminRoleId}/assign`).set(bearer(asAdmin)).send({ type: 'ai_agent', name: 'Bot' })).status).toBe(403);
    // The test keys above count against the five-keys limit of the route.
    await prismaBase.mcpApiKey.updateMany({ where: { tenantId: pair.a.id }, data: { revokedAt: new Date() } });
    const ok = await request(app).post('/api/mcp-keys').set(bearer(ownerToken)).send({ label: 'admin key', roleId: adminRoleId });
    expect(ok.status).toBe(201);
    // An MCP key is not a login: it cannot reach the role routes at all.
    expect((await request(app).post('/api/mcp-keys').set({ Authorization: `Bearer ${ok.body.key}` }).send({ label: 'k2', roleId: adminRoleId })).status).toBe(401);
  });
});
