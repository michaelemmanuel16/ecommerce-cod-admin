/**
 * M12-T05: stock_adjust, stock_transfer, stock_allocate (destructive: always wait for a confirm). Covers: a non-admin role proposes
 * and nothing moves; the preview shows the old and new quantity per location; confirm moves stock once (two confirms at once);
 * the audit row has before, after and the action id; a change of the quantity since the proposal is stale; a move the app route
 * refuses (more than on hand, wrong location type) is refused at the preview and nothing is saved; tenant B cannot see or confirm.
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
import { agentOf } from './helpers/aiAgent';
import { cacheOf, levelAt, stockUp } from './helpers/stock';

jest.setTimeout(90_000);

let pair: TwoTenants;
let ownerUserId: number;
let productId: number;
let store: number;
let kofi: number;
let esi: number;
let seq = 0;

const APP = () => ({ id: ownerUserId, channel: 'app' as const });
const rowOf = (id: string) => prismaBase.aiAction.findUniqueOrThrow({ where: { id } });
const auditOf = (actionId: string) => prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
const statuses = (rows: Array<{ metadata: unknown }>) => rows.map((a) => (a.metadata as { status: string }).status);
const keeper = () => agentOf(pair.a.id, { slug: `stk-${seq++}`, roleName: 'Stock keeper' });
const movements = (type: string) => prismaBase.inventoryTransfer.count({ where: { tenantId: pair.a.id, productId, transferType: type as never } });

async function propose(tool: string, input: Record<string, unknown>) {
  const agent = await keeper();
  const res = await runTool(tool as never, input, agent.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${JSON.stringify(res)}`);
  expectPlainPreview(tool, res.preview);
  return { ...agent, actionId: res.actionId, preview: res.preview as { summary: string; before: any[]; after: any[] } };
}

beforeAll(async () => {
  pair = await createTwoTenants('aistock');
  const tenantId = pair.a.id;
  ownerUserId = pair.a.ids.ownerUser;
  productId = pair.a.ids.product;
  const mkAgent = async (label: string) => {
    const u = await prismaBase.user.create({ data: { email: `${label}-${tenantId}@codadmin.test`, password: 'x', firstName: label, lastName: 'T', role: 'delivery_agent', tenantId } });
    return (await prismaBase.stockLocation.create({ data: { tenantId, name: `${label} agent`, type: 'agent', userId: u.id } })).id;
  };
  store = await stockUp(tenantId, productId, 100, { name: 'Main store' });
  kofi = await mkAgent('kofi');
  esi = await mkAgent('esi');
  await stockUp(tenantId, productId, 20, { locationId: kofi });
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('stock_adjust', () => {
  const input = (newQuantity: number) => ({ locationId: store, productId, newQuantity, reason: 'physical_count_correction' });

  it('a Stock keeper key proposes; the preview shows old and new quantity; nothing moves until confirm', async () => {
    const level0 = await levelAt(store, productId);
    const moves0 = await movements('adjustment');
    const { actionId, preview } = await propose('stock_adjust', input(level0 - 7));
    // Words, not ids: "100 <product> at Main store"
    expect(preview.before).toEqual([expect.stringMatching(new RegExp(`^${level0} .* at Main store$`))]);
    expect(preview.after).toEqual([expect.stringMatching(new RegExp(`^${level0 - 7} .* at Main store$`))]);
    expect(preview.summary).toContain(`from ${level0} to ${level0 - 7}`);
    expect(await levelAt(store, productId)).toBe(level0);
    expect(await movements('adjustment')).toBe(moves0);
    await expect(reject(pair.a.id, actionId, APP())).resolves.toMatchObject({ status: 'rejected' });
  });

  it('confirm sets the level once (two confirms at once), moves the cache, and the audit row has before, after and the action id', async () => {
    const level0 = await levelAt(store, productId);
    const cache0 = await cacheOf(productId);
    const moves0 = await movements('adjustment');
    const { actionId, ctx } = await propose('stock_adjust', input(level0 - 7));
    const results = await Promise.allSettled([confirm(pair.a.id, actionId, APP()), confirm(pair.a.id, actionId, APP())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await levelAt(store, productId)).toBe(level0 - 7);
    expect(await cacheOf(productId)).toBe(cache0 - 7);
    expect(await movements('adjustment')).toBe(moves0 + 1);
    const audit = await auditOf(actionId);
    expect(statuses(audit)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({
      userId: ctx.actorId, aiActionId: actionId,
      before: [expect.objectContaining({ locationId: store, quantity: level0 })],
      after: [expect.objectContaining({ locationId: store, quantity: level0 - 7 })],
    });
  });

  it('a quantity that changed since the proposal is stale: nothing moves', async () => {
    const { actionId } = await propose('stock_adjust', input(50));
    await stockUp(pair.a.id, productId, 3, { locationId: store });
    const level = await levelAt(store, productId);
    expect(await confirm(pair.a.id, actionId, APP())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await levelAt(store, productId)).toBe(level);
  });

  it('is refused where the app route refuses: no change, a negative number, reason other without a note, a missing location', async () => {
    const agent = await keeper();
    const level = await levelAt(store, productId);
    expect(await runTool('stock_adjust', input(level), agent.ctx)).toMatchObject({ status: 'error', error: 'No change' });
    expect(await runTool('stock_adjust', input(-1), agent.ctx)).toMatchObject({ status: 'invalid' });
    expect(await runTool('stock_adjust', { ...input(level + 1), reason: 'other' }, agent.ctx)).toMatchObject({ status: 'error', error: 'A note is required when the reason is Other' });
    expect(await runTool('stock_adjust', { ...input(level + 1), locationId: 999999 }, agent.ctx)).toMatchObject({ status: 'error', error: 'Stock location not found' });
    expect(await prismaBase.aiAction.count({ where: { tenantId: pair.a.id, tool: 'stock_adjust', status: 'proposed', input: { path: ['locationId'], equals: 999999 } } })).toBe(0);
  });

  it('tenant B cannot confirm or reject tenant A\'s action, and cannot adjust A\'s location', async () => {
    const { actionId } = await propose('stock_adjust', input(60));
    await expect(confirm(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    await expect(reject(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(actionId)).status).toBe('proposed');
    const agentB = await agentOf(pair.b.id, { slug: `stk-${seq++}`, roleName: 'Stock keeper' });
    expect(await runTool('stock_adjust', input(60), agentB.ctx)).toMatchObject({ status: 'error', error: 'Stock location not found' });
  });
});

describe('stock_allocate', () => {
  const input = (quantity: number, to = esi) => ({ productId, quantity, fromLocationId: store, toLocationId: to });

  it('proposes with old and new quantity at both locations; confirm moves the units once: source down, units in transit', async () => {
    const level0 = await levelAt(store, productId);
    const esi0 = await levelAt(esi, productId);
    const moves0 = await movements('allocation');
    const { actionId, preview, ctx } = await propose('stock_allocate', input(10));
    expect(preview.before).toEqual([expect.stringMatching(new RegExp(`^${level0} .* at Main store$`)), expect.stringMatching(new RegExp(`^${esi0} .* at esi agent$`))]);
    expect(preview.after).toEqual([expect.stringMatching(new RegExp(`^${level0 - 10} .* at Main store$`)), expect.stringMatching(new RegExp(`^${esi0} .* at esi agent, 10 in transit$`))]);
    expect(await levelAt(store, productId)).toBe(level0);
    expect(await movements('allocation')).toBe(moves0);

    const results = await Promise.allSettled([confirm(pair.a.id, actionId, APP()), confirm(pair.a.id, actionId, APP())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await levelAt(store, productId)).toBe(level0 - 10);
    expect(await levelAt(esi, productId)).toBe(esi0);
    expect(await movements('allocation')).toBe(moves0 + 1);
    const transfer = await prismaBase.inventoryTransfer.findFirstOrThrow({ where: { tenantId: pair.a.id, transferType: 'allocation', toLocationId: esi }, orderBy: { id: 'desc' } });
    expect(transfer).toMatchObject({ status: 'in_transit', quantity: 10, createdById: ctx.actorId });
    const audit = await auditOf(actionId);
    expect(statuses(audit)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ aiActionId: actionId, before: [expect.objectContaining({ quantity: level0 }), expect.anything()], after: [expect.objectContaining({ quantity: level0 - 10 }), expect.anything()] });
    expect((audit[1].metadata as { targetId: string }).targetId).toBe(String(transfer.id));
  });

  it('a quantity that changed at the store or the agent since the proposal is stale', async () => {
    const { actionId } = await propose('stock_allocate', input(5));
    await stockUp(pair.a.id, productId, 1, { locationId: esi });
    const level = await levelAt(store, productId);
    expect(await confirm(pair.a.id, actionId, APP())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await levelAt(store, productId)).toBe(level);
  });

  it('more than the store holds is refused at the preview ("Only N available"): no proposal, no negative level', async () => {
    const agent = await keeper();
    const level = await levelAt(store, productId);
    const before = await prismaBase.aiAction.count({ where: { tenantId: pair.a.id, tool: 'stock_allocate' } });
    expect(await runTool('stock_allocate', input(level + 1), agent.ctx)).toMatchObject({ status: 'error', error: `Only ${level} available at Main store` });
    expect(await prismaBase.aiAction.count({ where: { tenantId: pair.a.id, tool: 'stock_allocate' } })).toBe(before);
    expect(await levelAt(store, productId)).toBe(level);
  });

  it('a stock level that drops below the quantity before the confirm is stale, and the handler never takes a level below 0', async () => {
    const level = await levelAt(store, productId);
    const { actionId } = await propose('stock_allocate', input(level));
    await prismaBase.stockLevel.update({ where: { locationId_productId: { locationId: store, productId } }, data: { quantity: level - 1 } });
    expect(await confirm(pair.a.id, actionId, APP())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await levelAt(store, productId)).toBe(level - 1);
  });

  it('refuses the same location, an allocation from an agent, and a digital product', async () => {
    const agent = await keeper();
    expect(await runTool('stock_allocate', { ...input(1), toLocationId: store }, agent.ctx)).toMatchObject({ status: 'error', error: 'Cannot transfer to the same location' });
    expect(await runTool('stock_allocate', { productId, quantity: 1, fromLocationId: kofi, toLocationId: esi }, agent.ctx))
      .toMatchObject({ status: 'error', error: expect.stringContaining('An allocation comes from a store or a 3PL') });
    const digital = await prismaBase.product.create({ data: { sku: `AIS-D-${Date.now()}`, name: 'Ebook', category: 'x', price: 5, stockQuantity: 0, productType: 'digital', tenantId: pair.a.id } });
    expect(await runTool('stock_allocate', { ...input(1), productId: digital.id }, agent.ctx)).toMatchObject({ status: 'error', error: expect.stringContaining('digital product') });
  });

  it('tenant B cannot confirm tenant A\'s action', async () => {
    const { actionId } = await propose('stock_allocate', input(2));
    await expect(confirm(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    expect((await rowOf(actionId)).status).toBe('proposed');
  });
});

describe('stock_transfer', () => {
  const input = (quantity: number, extra: Record<string, unknown> = {}) => ({ productId, quantity, fromLocationId: kofi, toLocationId: esi, ...extra });

  it('agent to agent: proposes, then confirm moves the units once with the audit row', async () => {
    const kofi0 = await levelAt(kofi, productId);
    const esi0 = await levelAt(esi, productId);
    const moves0 = await movements('agent_transfer');
    const { actionId, preview } = await propose('stock_transfer', input(4));
    expect(preview.after[0]).toMatch(new RegExp(`^${kofi0 - 4} .* at kofi agent$`));
    expect(await levelAt(kofi, productId)).toBe(kofi0);

    const results = await Promise.allSettled([confirm(pair.a.id, actionId, APP()), confirm(pair.a.id, actionId, APP())]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await levelAt(kofi, productId)).toBe(kofi0 - 4);
    expect(await levelAt(esi, productId)).toBe(esi0);
    expect(await movements('agent_transfer')).toBe(moves0 + 1);
    const audit = await auditOf(actionId);
    expect(statuses(audit)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ aiActionId: actionId, before: [expect.objectContaining({ quantity: kofi0 }), expect.anything()] });
  });

  it('a return from an agent to the store works with a reason; a transfer from a store is refused (needs two agents)', async () => {
    const agent = await keeper();
    expect(await runTool('stock_transfer', { ...input(1), fromLocationId: store }, agent.ctx))
      .toMatchObject({ status: 'error', error: 'A transfer between agents needs two agents' });
    const kofi0 = await levelAt(kofi, productId);
    const { actionId } = await propose('stock_transfer', { ...input(2, { type: 'return_to_warehouse', reason: 'damaged' }), toLocationId: store });
    expect((await confirm(pair.a.id, actionId, APP())).status).toBe('done');
    expect(await levelAt(kofi, productId)).toBe(kofi0 - 2);
  });

  it('more than the agent holds is refused with the number; a stale quantity fails the confirm; tenant B cannot confirm', async () => {
    const agent = await keeper();
    const kofiNow = await levelAt(kofi, productId);
    expect(await runTool('stock_transfer', input(kofiNow + 1), agent.ctx)).toMatchObject({ status: 'error', error: `Only ${kofiNow} available at kofi agent` });
    const { actionId } = await propose('stock_transfer', input(1));
    await expect(confirm(pair.b.id, actionId, APP())).rejects.toMatchObject({ statusCode: 404 });
    await stockUp(pair.a.id, productId, 1, { locationId: kofi });
    expect(await confirm(pair.a.id, actionId, APP())).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
  });
});
