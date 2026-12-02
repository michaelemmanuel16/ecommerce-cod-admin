/**
 * M12-T04: reminder_create, comment_add (no money, no lock) and expense_add (money). Covers: a Call rep key runs the two notes tools
 * at once, a Stock keeper key gets `proposed` and nothing changes; confirm runs once with an audit row (before, after, aiActionId);
 * the stale key; tenant B cannot see or confirm tenant A's action; expense_add posts the ledger once with source `ai`, two confirms
 * at once give one posting.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { confirm, reject, STALE_REASON } from '../../services/aiActionService';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { expectPlainPreview } from './helpers/plainPreview';
import { agentOf, roleByName } from './helpers/aiAgent';

jest.setTimeout(90_000);

let pair: TwoTenants;
let orderId: number;
let ownerUserId: number;
let personId: number;
let seq = 0;

const APP = () => ({ id: ownerUserId, channel: 'app' as const });
const rowOf = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });
const auditOf = (actionId: string) => prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
const statuses = (rows: Array<{ metadata: unknown }>) => rows.map((a) => (a.metadata as { status: string }).status);
// D10: every seeded non-admin role runs comment_add and reminder_create at once. A role with the toggle turned back on (an empty no-confirm list) proposes.
let confirmOnRoleId: number;
const keeper = () => agentOf(pair.a.id, { slug: `ntx-${seq++}`, roleId: confirmOnRoleId });
const callRep = () => agentOf(pair.a.id, { slug: `ntx-${seq++}`, roleName: 'Call rep' });
const commentsOn = () => prismaBase.comment.count({ where: { tenantId: pair.a.id, thread: { subjectType: 'order', subjectId: orderId } } });
const remindersFor = () => prismaBase.reminder.count({ where: { tenantId: pair.a.id, assignedToId: personId } });
const expensesAi = () => prismaBase.expense.findMany({ where: { tenantId: pair.a.id, source: 'ai' }, orderBy: { id: 'asc' } });

const dueAt = () => new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
const today = () => new Date().toISOString().slice(0, 10);

async function proposeAs(make: typeof keeper, tool: string, input: Record<string, unknown>) {
  const agent = await make();
  const res = await runTool(tool as never, input, agent.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${JSON.stringify(res)}`);
  expectPlainPreview(tool, res.preview);
  return { ...agent, actionId: res.actionId, preview: res.preview };
}

beforeAll(async () => {
  pair = await createTwoTenants('ainotes');
  orderId = pair.a.ids.order;
  ownerUserId = pair.a.ids.ownerUser;
  personId = pair.a.users.admin.id;
  const stockKeeper = await roleByName(pair.a.id, 'Stock keeper');
  confirmOnRoleId = (await prismaBase.role.create({
    data: { tenantId: pair.a.id, name: 'Stock keeper confirm on', presetRole: stockKeeper.presetRole, permissions: stockKeeper.permissions as object, confirmFreeTools: [] },
  })).id;
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('comment_add', () => {
  const input = () => ({ subjectType: 'order', subjectId: orderId, body: 'Customer asked for a later delivery.' });

  it('a Call rep key (on the no-confirm list) runs it at once; the audit row has the new comment', async () => {
    const agent = await callRep();
    const before = await commentsOn();
    const res = await runTool('comment_add', input(), agent.ctx);
    expect(res.status).toBe('ok');
    expect(await commentsOn()).toBe(before + 1);
    const audit = (await prismaBase.auditLog.findMany({ where: { tenantId: pair.a.id, resource: 'tool', resourceId: 'comment_add' }, orderBy: { id: 'desc' }, take: 1 }))[0];
    expect(audit).toMatchObject({ userId: agent.ctx.actorId, after: { subjectType: 'order', subjectId: orderId } });
    expect((audit.metadata as { status: string }).status).toBe('ok');
  });

  it('a Stock keeper style role proposes: nothing is written; confirm writes once with before, after and the action id', async () => {
    const before = await commentsOn();
    const { actionId, preview, ctx } = await proposeAs(keeper, 'comment_add', input());
    expect(preview.summary).toContain('Customer asked');
    expect(await commentsOn()).toBe(before);

    const res = await confirm(pair.a.id, actionId, APP());
    expect(res).toMatchObject({ actionId, status: 'done' });
    expect(await commentsOn()).toBe(before + 1);
    const audit = await auditOf(actionId);
    expect(statuses(audit)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, aiActionId: actionId, after: { subjectType: 'order', subjectId: orderId, body: input().body } });
    await expect(confirm(pair.a.id, actionId, APP())).rejects.toMatchObject({ statusCode: 409 });
    expect(await commentsOn()).toBe(before + 1);
  });

  it('the preview names the people a mention notifies (the notice carries the comment text)', async () => {
    const admin = await prismaBase.user.findUniqueOrThrow({ where: { id: personId }, select: { firstName: true, lastName: true } });
    const name = `${admin.firstName} ${admin.lastName}`.trim();
    const { preview } = await proposeAs(keeper, 'comment_add', { ...input(), mentionIds: [personId] });
    expect(preview.summary).toContain(`It notifies ${name}.`);
    expect(preview.after).toMatchObject({ Notifies: name });
  });

  it('a record that is gone since the proposal fails it with "This changed. Review again."', async () => {
    const order = await prismaBase.order.create({ data: { tenantId: pair.a.id, customerId: pair.a.ids.customer, status: 'confirmed', subtotal: 5, shippingCost: 0, totalAmount: 5, codAmount: 5 } as never });
    const { actionId } = await proposeAs(keeper, 'comment_add', { subjectType: 'order', subjectId: order.id, body: 'x' });
    await prismaBase.order.delete({ where: { id: order.id } });
    expect(await confirm(pair.a.id, actionId, APP())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
  });

  it('a comment on an order of tenant A is refused for tenant B; B cannot confirm or reject A\'s action', async () => {
    const { actionId } = await proposeAs(keeper, 'comment_add', input());
    await expect(confirm(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    await expect(reject(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(actionId)).status).toBe('proposed');
    const agentB = await agentOf(pair.b.id, { slug: `ntx-${seq++}`, roleName: 'Call rep' });
    const res = await runTool('comment_add', input(), agentB.ctx);
    expect(res).toMatchObject({ status: 'error' });
  });
});

describe('reminder_create', () => {
  const input = () => ({ note: 'Call the customer back', dueAt: dueAt(), assignedToId: personId, subjectType: 'order', subjectId: orderId });

  it('a Call rep key runs it at once', async () => {
    const agent = await callRep();
    const before = await remindersFor();
    const res = await runTool('reminder_create', input(), agent.ctx);
    expect(res.status).toBe('ok');
    expect(await remindersFor()).toBe(before + 1);
    const made = await prismaBase.reminder.findFirstOrThrow({ where: { tenantId: pair.a.id, assignedToId: personId }, orderBy: { id: 'desc' } });
    expect(made).toMatchObject({ createdById: agent.ctx.actorId, status: 'pending', subjectType: 'order', subjectId: orderId });
  });

  it('a Stock keeper style role proposes; confirm creates it once, with the audit row', async () => {
    const before = await remindersFor();
    const { actionId, ctx } = await proposeAs(keeper, 'reminder_create', input());
    expect(await remindersFor()).toBe(before);
    const results = await Promise.allSettled([confirm(pair.a.id, actionId, APP()), confirm(pair.a.id, actionId, APP())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await remindersFor()).toBe(before + 1);
    const audit = await auditOf(actionId);
    expect(statuses(audit)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, aiActionId: actionId, after: { assignedToId: personId, status: 'pending' } });
  });

  it('the preview refuses what cannot run: a past time, an AI agent as the person', async () => {
    const agent = await keeper();
    const past = await runTool('reminder_create', { ...input(), dueAt: new Date(Date.now() - 3600_000).toISOString() }, agent.ctx);
    expect(past).toMatchObject({ status: 'error', error: 'The due time must be in the future' });
    const toAgent = await runTool('reminder_create', { ...input(), assignedToId: agent.userId }, agent.ctx);
    expect(toAgent).toMatchObject({ status: 'error' });
  });

  it('a person who is deactivated since the proposal fails it as stale', async () => {
    const person = await prismaBase.user.create({ data: { email: `ntx-p-${Date.now()}@codadmin.test`, password: 'x', firstName: 'P', lastName: 'T', role: 'manager', tenantId: pair.a.id } });
    const { actionId } = await proposeAs(keeper, 'reminder_create', { ...input(), assignedToId: person.id });
    await prismaBase.user.update({ where: { id: person.id }, data: { isActive: false } });
    expect(await confirm(pair.a.id, actionId, APP())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
  });

  it('tenant B cannot confirm tenant A\'s action', async () => {
    const { actionId } = await proposeAs(keeper, 'reminder_create', input());
    await expect(confirm(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(actionId)).status).toBe('proposed');
  });
});

describe('expense_add (money: always waits, even for a role with a no-confirm list)', () => {
  const input = (description = 'Packing tape') => ({ category: 'Packaging', amount: '125.50', description, expenseDate: today(), paidFrom: 'cash' });
  const entryOf = (id: number) => prismaBase.journalEntry.findMany({ where: { sourceType: 'expense', sourceId: id, isVoided: false } });

  it('a Call rep key is denied (no financial cell); a role with the cell proposes, never runs at once', async () => {
    const rep = await callRep();
    expect(await runTool('expense_add', input(), rep.ctx)).toMatchObject({ status: 'denied' });
    const admin = await agentOf(pair.a.id, { slug: `ntx-${seq++}`, roleName: 'Admin' });
    const res = await runTool('expense_add', input(), admin.ctx);
    expect(res.status).toBe('proposed');
    expect(await expensesAi()).toHaveLength(0);
  });

  it('confirm posts one expense and one ledger entry with source ai; two confirms at once post once', async () => {
    const admin = await agentOf(pair.a.id, { slug: `ntx-${seq++}`, roleName: 'Admin' });
    const proposed = await runTool('expense_add', input('Two at once'), admin.ctx);
    if (proposed.status !== 'proposed') throw new Error('expected proposed');
    const { actionId } = proposed;
    expect(await expensesAi()).toHaveLength(0);

    const results = await Promise.allSettled([confirm(pair.a.id, actionId, APP()), confirm(pair.a.id, actionId, APP())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const expenses = await expensesAi();
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({ source: 'ai', category: 'Packaging', description: 'Two at once', paidFrom: 'cash', recordedBy: admin.userId });
    expect(Number(expenses[0].amount)).toBe(125.5);
    expect(await entryOf(expenses[0].id)).toHaveLength(1);
    expect(expenses[0].journalEntryId).not.toBeNull();

    const audit = await auditOf(actionId);
    expect(statuses(audit)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ aiActionId: actionId, after: { expenseId: expenses[0].id, source: 'ai', journalEntryId: expenses[0].journalEntryId } });
  });

  it('a stale proposal fails and posts nothing; a bad category or date is refused with nothing saved', async () => {
    const admin = await agentOf(pair.a.id, { slug: `ntx-${seq++}`, roleName: 'Admin' });
    const proposed = await runTool('expense_add', input('Stale one'), admin.ctx);
    if (proposed.status !== 'proposed') throw new Error('expected proposed');
    const before = (await expensesAi()).length;
    await prismaBase.aiAction.update({ where: { id: proposed.actionId }, data: { staleKey: { category: 'Packaging', closedMonth: true } } });
    expect(await confirm(pair.a.id, proposed.actionId, APP())).toEqual({ actionId: proposed.actionId, status: 'failed', reason: STALE_REASON });
    expect(await expensesAi()).toHaveLength(before);

    expect(await runTool('expense_add', { ...input(), category: 'Yachts' }, admin.ctx)).toMatchObject({ status: 'invalid' });
    expect(await runTool('expense_add', { ...input(), expenseDate: '2026-02-30' }, admin.ctx)).toMatchObject({ status: 'error' });
    expect(await runTool('expense_add', { ...input(), amount: '-5' }, admin.ctx)).toMatchObject({ status: 'invalid' });
  });

  it('tenant B cannot confirm tenant A\'s expense', async () => {
    const admin = await agentOf(pair.a.id, { slug: `ntx-${seq++}`, roleName: 'Admin' });
    const proposed = await runTool('expense_add', input('Cross tenant'), admin.ctx);
    if (proposed.status !== 'proposed') throw new Error('expected proposed');
    await expect(confirm(pair.b.id, proposed.actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(proposed.actionId)).status).toBe('proposed');
  });
});
