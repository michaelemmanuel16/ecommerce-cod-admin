/**
 * M12-T09: the four MCP tools an agent uses to follow and settle its proposals. Covers: an Admin agent proposes, then confirms after the
 * owner's yes (R5, D8); a non-admin key cannot confirm or reject (denied, nothing changes); a `confirmedActionId` in the input is ignored;
 * the status shows the reject reason; list scopes (Admin: the company, other keys: their own); another tenant's action is not found; every
 * call writes an audit row; a confirm does not create a proposal of its own.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import { allowedTools, runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { runInTenant } from '../../utils/tenantContext';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf } from './helpers/aiAgent';
import { toolAuditRows } from './helpers/callTool';

jest.setTimeout(90_000);

let pair: TwoTenants;
let orderId: number;
let seq = 0;

const statusOfOrder = async () => (await prismaBase.order.findUniqueOrThrow({ where: { id: orderId } })).status;
const rowOf = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });
const actionCount = (tenantId: string) => prismaBase.aiAction.count({ where: { tenantId } });
const agent = (roleName: string, tenantId = pair.a.id) => agentOf(tenantId, { slug: `mcp-${seq++}`, roleName });

/** The agent proposes `orders_update_status` and gets the action id. */
async function propose(who: Awaited<ReturnType<typeof agent>>, status = 'preparing') {
  const res = await runTool('orders_update_status', { orderId, status }, who.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}`);
  return res.actionId;
}

beforeAll(async () => {
  pair = await createTwoTenants('aimcp');
  orderId = pair.a.ids.order;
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
  await prismaBase.order.update({ where: { id: orderId }, data: { status: 'confirmed' } });
});

describe('ai_action_confirm (Admin agent)', () => {
  it('an Admin agent proposes, the owner says yes in chat, then it confirms: the change runs once, money included path is the same', async () => {
    const admin = await agent('Admin');
    const actionId = await propose(admin);
    expect(await statusOfOrder()).toBe('confirmed'); // nothing ran yet (R5)
    const before = await actionCount(pair.a.id);

    const res = await runTool('ai_action_confirm', { actionId }, admin.ctx);
    expect(res).toMatchObject({ status: 'ok', data: { actionId, status: 'done' } });
    expect(await statusOfOrder()).toBe('preparing');
    expect(await rowOf(actionId)).toMatchObject({ status: 'done', confirmerId: admin.ctx.actorId, confirmChannel: 'mcp', channel: 'mcp' });
    // The confirm is not itself held by the gate: it made no new proposal
    expect(await actionCount(pair.a.id)).toBe(before);

    // The change has its own audit row with the action id, and the confirm call has one of its own
    const changeRows = (await toolAuditRows(pair.a.id, 'orders_update_status')).filter((r) => r.aiActionId === actionId);
    expect(changeRows.map((r) => (r.metadata as any).status)).toEqual(['proposed', 'ok']);
    const confirmRows = (await toolAuditRows(pair.a.id, 'ai_action_confirm')).filter((r) => r.resourceId === 'ai_action_confirm' && r.userId === admin.ctx.actorId);
    expect(confirmRows).toHaveLength(1);
    expect(confirmRows[0]).toMatchObject({ before: { status: 'proposed' }, after: { status: 'done' } });

    // A second confirm is refused, the change does not run again
    const again = await runTool('ai_action_confirm', { actionId }, admin.ctx);
    expect(again).toMatchObject({ status: 'error', error: 'This action was already handled.' });
  });

  it('an Admin agent can confirm the proposal of another agent in its tenant', async () => {
    const keeper = await agent('Stock keeper');
    const actionId = await propose(keeper);
    const admin = await agent('Admin');
    expect(await runTool('ai_action_confirm', { actionId }, admin.ctx)).toMatchObject({ status: 'ok', data: { status: 'done' } });
    expect(await statusOfOrder()).toBe('preparing');
  });

  it('a change that went stale fails with "This changed. Review again." and the agent reads it with the status tool', async () => {
    const admin = await agent('Admin');
    const actionId = await propose(admin);
    await prismaBase.order.update({ where: { id: orderId }, data: { status: 'delivered' } });
    expect(await runTool('ai_action_confirm', { actionId }, admin.ctx)).toMatchObject({ status: 'ok', data: { status: 'failed', reason: 'This changed. Review again.' } });
    expect(await runTool('ai_action_status', { actionId }, admin.ctx)).toMatchObject({ status: 'ok', data: { status: 'failed', reason: 'This changed. Review again.' } });
  });

  it('another tenant cannot see or confirm the action', async () => {
    const admin = await agent('Admin');
    const actionId = await propose(admin);
    const adminB = await agent('Admin', pair.b.id);
    expect(await runTool('ai_action_confirm', { actionId }, adminB.ctx)).toMatchObject({ status: 'error', error: 'Action not found' });
    expect(await runTool('ai_action_reject', { actionId }, adminB.ctx)).toMatchObject({ status: 'error', error: 'Action not found' });
    expect(await runTool('ai_action_status', { actionId }, adminB.ctx)).toMatchObject({ status: 'error', error: 'Action not found' });
    const listed = await runTool('ai_action_list', {}, adminB.ctx);
    expect(JSON.stringify(listed)).not.toContain(actionId);
    expect((await rowOf(actionId)).status).toBe('proposed');
    expect(await statusOfOrder()).toBe('confirmed');
  });
});

describe('a non-admin key', () => {
  it('cannot confirm or reject: denied, and the action and the order stay as they were', async () => {
    const keeper = await agent('Stock keeper');
    const actionId = await propose(keeper);
    for (const tool of ['ai_action_confirm', 'ai_action_reject'] as const) {
      const res = await runTool(tool, { actionId }, keeper.ctx);
      expect(res).toMatchObject({ status: 'denied' });
    }
    expect((await rowOf(actionId)).status).toBe('proposed');
    expect(await statusOfOrder()).toBe('confirmed');
    const denied = (await toolAuditRows(pair.a.id, 'ai_action_confirm')).filter((r) => r.userId === keeper.ctx.actorId);
    expect(denied.map((r) => (r.metadata as any).status)).toEqual(['denied']);
  });

  it('a custom role with base role admin is not an Admin agent', async () => {
    const adminRole = await prismaBase.role.findFirstOrThrow({ where: { tenantId: pair.a.id, name: 'Admin' } });
    const custom = await prismaBase.role.create({
      data: { tenantId: pair.a.id, name: 'Custom admin mcp', presetRole: 'admin', permissions: adminRole.permissions as object },
    });
    const who = await agentOf(pair.a.id, { slug: `mcp-${seq++}`, roleId: custom.id });
    const actionId = await propose(who);
    expect(await runTool('ai_action_confirm', { actionId }, who.ctx)).toMatchObject({ status: 'denied' });
    expect((await rowOf(actionId)).status).toBe('proposed');
  });

  it('does not see the confirm and reject tools in its tool list; an Admin agent does', async () => {
    const keeper = await agent('Stock keeper');
    const admin = await agent('Admin');
    // tools/list runs inside the key's tenant, as createServer does
    const names = async (ctx: typeof keeper.ctx) => runInTenant(ctx.tenantId, async () => (await allowedTools(ctx)).map((t) => t.name));
    const keeperNames = await names(keeper.ctx);
    expect(keeperNames).toEqual(expect.arrayContaining(['ai_action_list', 'ai_action_status']));
    expect(keeperNames).not.toContain('ai_action_confirm');
    expect(keeperNames).not.toContain('ai_action_reject');
    expect(await names(admin.ctx)).toEqual(expect.arrayContaining(['ai_action_list', 'ai_action_status', 'ai_action_confirm', 'ai_action_reject']));
  });

  it('a confirmedActionId in the input is ignored: the write still only proposes, and the confirm still needs the Admin role', async () => {
    const keeper = await agent('Stock keeper');
    const actionId = await propose(keeper);
    const second = await runTool('orders_update_status', { orderId, status: 'preparing', confirmedActionId: actionId }, keeper.ctx);
    expect(second.status).toBe('proposed');
    expect((second as { actionId: string }).actionId).not.toBe(actionId);
    expect(await runTool('ai_action_confirm', { actionId, confirmedActionId: actionId }, keeper.ctx)).toMatchObject({ status: 'denied' });
    expect(await statusOfOrder()).toBe('confirmed');
    expect((await rowOf(actionId)).status).toBe('proposed');
  });

  it('a confirm needs a real action id', async () => {
    const admin = await agent('Admin');
    expect(await runTool('ai_action_confirm', { actionId: 'not-an-id' }, admin.ctx)).toMatchObject({ status: 'invalid' });
    expect(await runTool('ai_action_confirm', {}, admin.ctx)).toMatchObject({ status: 'invalid' });
  });
});

describe('ai_action_reject and ai_action_status', () => {
  it('an Admin agent rejects with a reason; the proposing key reads the reason, and the change never runs', async () => {
    const keeper = await agent('Stock keeper');
    const admin = await agent('Admin');
    const actionId = await propose(keeper);
    expect(await runTool('ai_action_status', { actionId }, keeper.ctx)).toMatchObject({ status: 'ok', data: { status: 'proposed', reason: null } });

    expect(await runTool('ai_action_reject', { actionId, reason: 'Wrong order, ask the customer first' }, admin.ctx)).toMatchObject({ status: 'ok', data: { status: 'rejected' } });
    expect(await runTool('ai_action_status', { actionId }, keeper.ctx)).toMatchObject({
      status: 'ok', data: { actionId, status: 'rejected', reason: 'Wrong order, ask the customer first', tool: 'orders_update_status' },
    });
    expect(await statusOfOrder()).toBe('confirmed');
    expect(await runTool('ai_action_confirm', { actionId }, admin.ctx)).toMatchObject({ status: 'error', error: 'This action was already handled.' });
  });

  it('a key sees the status of its own action only; an Admin agent sees any in its tenant', async () => {
    const keeper = await agent('Stock keeper');
    const other = await agent('Stock keeper');
    const admin = await agent('Admin');
    const actionId = await propose(keeper);
    expect(await runTool('ai_action_status', { actionId }, other.ctx)).toMatchObject({ status: 'error', error: 'Action not found' });
    expect(await runTool('ai_action_status', { actionId }, admin.ctx)).toMatchObject({ status: 'ok', data: { actionId, status: 'proposed' } });
  });
});

describe('ai_action_list', () => {
  it('an Admin agent lists the proposed actions of the company; another key lists only its own; another tenant sees none of them', async () => {
    const keeperA = await agent('Stock keeper');
    const keeperB = await agent('Stock keeper');
    const admin = await agent('Admin');
    const a1 = await propose(keeperA);
    const a2 = await propose(keeperB);

    const idsOf = (res: any) => (res.data.actions as Array<{ actionId: string }>).map((x) => x.actionId);
    const asAdmin = await runTool('ai_action_list', {}, admin.ctx);
    expect(asAdmin.status).toBe('ok');
    expect(idsOf(asAdmin)).toEqual(expect.arrayContaining([a1, a2]));
    expect((asAdmin as any).data.actions.every((x: { status: string }) => x.status === 'proposed')).toBe(true);
    expect((asAdmin as any).data.actions.find((x: { actionId: string }) => x.actionId === a1)).toMatchObject({
      tool: 'orders_update_status', summary: expect.any(String), after: expect.anything(), agent: { id: keeperA.ctx.actorId },
    });

    const own = await runTool('ai_action_list', {}, keeperA.ctx);
    expect(idsOf(own)).toContain(a1);
    expect(idsOf(own)).not.toContain(a2);

    const adminB = await agent('Admin', pair.b.id);
    expect(idsOf(await runTool('ai_action_list', {}, adminB.ctx))).toEqual([]);
  });

  it('filters by status', async () => {
    const keeper = await agent('Stock keeper');
    const admin = await agent('Admin');
    const actionId = await propose(keeper);
    await runTool('ai_action_reject', { actionId }, admin.ctx);
    const rejected = await runTool('ai_action_list', { status: 'rejected' }, keeper.ctx);
    expect((rejected as any).data.actions.map((x: { actionId: string }) => x.actionId)).toContain(actionId);
    const proposed = await runTool('ai_action_list', {}, keeper.ctx);
    expect((proposed as any).data.actions.map((x: { actionId: string }) => x.actionId)).not.toContain(actionId);
    expect(await runTool('ai_action_list', { status: 'bogus' }, keeper.ctx)).toMatchObject({ status: 'invalid' });
  });
});
