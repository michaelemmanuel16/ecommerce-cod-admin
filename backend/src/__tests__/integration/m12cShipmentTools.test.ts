/**
 * M12-T06: write tools shipment_create and shipment_receive. Covers: propose changes nothing, confirm changes once with an audit row
 * (before, after, aiActionId), the landed cost per counted unit (300 shipped, 288 counted, 12 short), receive is idempotent, two
 * confirms at once run once, a stale proposal, another tenant's shipment and action, and the Legacy MCP role never gains the tools.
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
import { expectPlainPreview } from './helpers/plainPreview';
import { agentOf } from './helpers/aiAgent';
import { runConfirmed } from './helpers/directWrite';
import { levelAt, stockUp } from './helpers/stock';

jest.setTimeout(180_000);

const SUFFIX = Date.now();
const YESTERDAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
let tenantA: string;
let tenantB: string;
let ownerA: { id: number };
let ownerB: { id: number };
let productId: number;
let swift: number;
let seq = 0;

const CREATE = () => ({ productId, supplier: 'Accra Print House', quantity: 300, unitCost: 27, shippingCost: 450, customsDuties: 0, otherCosts: 150 });
const RECEIVE = (shipmentId: number, extra: Record<string, unknown> = {}) =>
  ({ shipmentId, locationId: swift, receivedAt: YESTERDAY, quantityCounted: 288, countSource: 'own_count', ...extra });
const shipmentCount = () => prismaBase.inventoryShipment.count({ where: { tenantId: tenantA } });
const entriesOf = (id: number) => prismaBase.journalEntry.count({ where: { tenantId: tenantA, sourceType: 'inventory_purchase', sourceId: id } });
const movementsOf = (id: number) => prismaBase.inventoryTransfer.count({ where: { tenantId: tenantA, shipmentId: id } });
const stockKeeper = (tenantId = tenantA) => agentOf(tenantId, { slug: `m12c-ship-${seq++}`, roleName: 'Stock keeper' });

async function propose(tool: 'shipment_create' | 'shipment_receive', input: unknown, agent?: Awaited<ReturnType<typeof stockKeeper>>) {
  const who = agent ?? (await stockKeeper());
  const res = await runTool(tool, input, who.ctx);
  if (res.status !== 'proposed') throw new Error(`expected proposed, got ${res.status}: ${(res as any).error}`);
  expectPlainPreview(tool, res.preview);
  return { ...who, actionId: res.actionId, preview: res.preview };
}

/** A shipment made through an Admin agent's proposal and its confirm (a write with no role is refused, M12-T15). */
async function directShipment(): Promise<number> {
  const res = await runConfirmed('shipment_create', CREATE(), tenantA);
  if (res.status !== 'ok') throw new Error(JSON.stringify(res));
  return (res.data as any).shipmentId;
}

beforeAll(async () => {
  tenantA = (await createTenant('M12c Ship A', { currency: 'GHS' })).id;
  tenantB = (await createTenant('M12c Ship B', { currency: 'GHS' })).id;
  await seedTenantDefaults(tenantA);
  await seedTenantDefaults(tenantB);
  ownerA = await mkUser(tenantA, 'owner', 'super_admin');
  ownerB = await mkUser(tenantB, 'owner', 'super_admin');
  productId = (await prismaBase.product.create({ data: { sku: `M12C-COPY-${SUFFIX}`, name: 'Copybook set', category: 'x', price: 249, cogs: 30, stockQuantity: 0, tenantId: tenantA } })).id;
  await stockUp(tenantA, productId, 100, { name: 'Own store' });
  swift = (await prismaBase.stockLocation.create({ data: { tenantId: tenantA, name: 'Swift 3PL', type: 'partner_3pl' } })).id;
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await deleteTenantRows([tenantA, tenantB]);
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('shipment_create', () => {
  it('propose changes nothing; the preview shows the total and the landed cost', async () => {
    const before = await shipmentCount();
    const { actionId, preview } = await propose('shipment_create', CREATE());
    expect(await shipmentCount()).toBe(before);
    expect(preview.summary).toContain('GH₵8,700');
    expect(preview.after).toMatchObject({ Quantity: 300, 'Total cost': 'GH₵8,700', 'Landed cost per unit': 'GH₵29' });
    expect(await prismaBase.aiAction.findUniqueOrThrow({ where: { id: actionId } })).toMatchObject({ tool: 'shipment_create', status: 'proposed' });
  });

  it('confirm creates one pending shipment; the audit row has after and the action id', async () => {
    const before = await shipmentCount();
    const { actionId, ctx } = await propose('shipment_create', CREATE());
    const res = await confirm(tenantA, actionId, { id: ownerA.id, channel: 'app' });
    expect(res).toMatchObject({ status: 'done', data: { created: true, status: 'pending', quantity: 300, totalCost: '8700.00' } });
    expect(await shipmentCount()).toBe(before + 1);
    const id = (res.data as any).shipmentId;
    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.metadata as any).status)).toEqual(['proposed', 'ok']);
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, channel: 'mcp', after: { id, status: 'pending', quantity: 300 } });
    expect((audit[1].metadata as any).targetId).toBe(String(id));
  });

  it('a preview that cannot run shows the error and saves nothing', async () => {
    const agent = await stockKeeper();
    const count = () => prismaBase.aiAction.count({ where: { tenantId: tenantA, proposerId: agent.ctx.actorId } });
    expect(await runTool('shipment_create', { ...CREATE(), productId: 987654321 }, agent.ctx)).toMatchObject({ status: 'error', error: 'Product not found' });
    expect(await runTool('shipment_create', { ...CREATE(), currency: 'CNY' }, agent.ctx)).toMatchObject({ status: 'error', error: expect.stringContaining('No exchange rate from CNY to GHS') });
    expect(await count()).toBe(0);
  });

  it('a change to the product since the proposal fails the confirm with "This changed. Review again."', async () => {
    const { actionId } = await propose('shipment_create', CREATE());
    const before = await shipmentCount();
    await prismaBase.product.update({ where: { id: productId }, data: { name: 'Copybook set v2' } });
    expect(await confirm(tenantA, actionId, { id: ownerA.id, channel: 'app' })).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await shipmentCount()).toBe(before);
    await prismaBase.product.update({ where: { id: productId }, data: { name: 'Copybook set' } });
  });

  it('tenant B cannot use tenant A\'s product, and cannot confirm tenant A\'s action', async () => {
    const agentB = await agentOf(tenantB, { slug: `m12c-ship-b-${seq++}`, roleName: 'Stock keeper' });
    expect(await runTool('shipment_create', CREATE(), agentB.ctx)).toMatchObject({ status: 'error', error: 'Product not found' });
    const { actionId } = await propose('shipment_create', CREATE());
    await expect(confirm(tenantB, actionId, { id: ownerB.id, channel: 'app' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await prismaBase.aiAction.findUniqueOrThrow({ where: { id: actionId } })).status).toBe('proposed');
  });
});

describe('shipment_receive', () => {
  it('the worked example: 300 shipped, 288 counted, 12 short; landed cost per counted unit', async () => {
    const id = await directShipment();
    const { actionId, ctx, preview } = await propose('shipment_receive', RECEIVE(id));
    // Nothing moved by the proposal
    expect(await movementsOf(id)).toBe(0);
    expect((await prismaBase.inventoryShipment.findUniqueOrThrow({ where: { id } })).status).toBe('pending');
    expect(preview.summary).toContain('Receive 288 of 300 Copybook set into Swift 3PL');
    expect(preview.after).toMatchObject({ Status: 'Received', Counted: 288, Short: 12, 'Landed cost per unit': 'GH₵30.21', 'Total cost in store currency': 'GH₵8,700', 'Claim amount': 'GH₵324' });

    const swiftBefore = await levelAt(swift, productId);
    const res = await confirm(tenantA, actionId, { id: ownerA.id, channel: 'app' });
    expect(res).toMatchObject({ status: 'done', data: { received: true, status: 'received', shipped: 300, counted: 288, short: 12, landedCostPerUnit: '30.21', claimAmount: '324.00' } });
    expect(await levelAt(swift, productId)).toBe(swiftBefore + 288);
    expect(await movementsOf(id)).toBe(1);
    expect(await entriesOf(id)).toBe(1);
    const row = await prismaBase.inventoryShipment.findUniqueOrThrow({ where: { id } });
    expect([row.status, row.quantityCounted, row.shortQuantity, Number(row.landedCostPerUnit)]).toEqual(['received', 288, 12, 30.2083]);

    const audit = await prismaBase.auditLog.findMany({ where: { aiActionId: actionId }, orderBy: { id: 'asc' } });
    expect(audit[1]).toMatchObject({ userId: ctx.actorId, before: { status: 'pending', quantity: 300 }, after: { status: 'received', quantityCounted: 288, shortQuantity: 12, landedCostPerUnit: '30.21' } });
  });

  it('is idempotent: a second receive changes nothing and says so', async () => {
    const id = await directShipment();
    const first = await propose('shipment_receive', RECEIVE(id));
    expect((await confirm(tenantA, first.actionId, { id: ownerA.id, channel: 'app' })).status).toBe('done');
    const stock = await levelAt(swift, productId);

    // Proposal for a received shipment: the preview says nothing will change
    const second = await propose('shipment_receive', RECEIVE(id));
    expect(second.preview.summary).toBe(`Shipment ${id} is already received. Nothing will change.`);
    const res = await confirm(tenantA, second.actionId, { id: ownerA.id, channel: 'app' });
    expect(res).toMatchObject({ status: 'done', data: { received: false, status: 'received', message: expect.stringContaining('already received') } });
    expect(await levelAt(swift, productId)).toBe(stock);
    expect(await movementsOf(id)).toBe(1);
    expect(await entriesOf(id)).toBe(1);

    // Another proposal and confirm answers the same
    const direct = await runConfirmed('shipment_receive', RECEIVE(id), tenantA);
    expect(direct).toMatchObject({ status: 'ok', data: { received: false } });
    expect(await movementsOf(id)).toBe(1);
  });

  it('two confirms at once receive once', async () => {
    const id = await directShipment();
    const { actionId } = await propose('shipment_receive', RECEIVE(id));
    const results = await Promise.allSettled([confirm(tenantA, actionId, { id: ownerA.id, channel: 'app' }), confirm(tenantA, actionId, { id: ownerA.id, channel: 'app' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 });
    expect(await movementsOf(id)).toBe(1);
    expect(await entriesOf(id)).toBe(1);
  });

  it('a change to the shipment since the proposal fails the confirm; nothing is received', async () => {
    const id = await directShipment();
    const { actionId } = await propose('shipment_receive', RECEIVE(id));
    await prismaBase.inventoryShipment.update({ where: { id }, data: { quantity: 310 } });
    expect(await confirm(tenantA, actionId, { id: ownerA.id, channel: 'app' })).toEqual({ actionId, status: 'failed', reason: STALE_REASON });
    expect(await movementsOf(id)).toBe(0);
  });

  it('a count above the units shipped shows the service error in the preview and saves nothing', async () => {
    const id = await directShipment();
    const agent = await stockKeeper();
    const res = await runTool('shipment_receive', RECEIVE(id, { quantityCounted: 301 }), agent.ctx);
    expect(res).toMatchObject({ status: 'error', error: 'Counted quantity cannot be above the 300 shipped' });
    expect(await prismaBase.aiAction.count({ where: { tenantId: tenantA, proposerId: agent.ctx.actorId } })).toBe(0);
  });

  it('is destructive: an Admin agent proposes and the lock holds for a role with it on the no-confirm list', async () => {
    const id = await directShipment();
    const stock = await prismaBase.role.findFirstOrThrow({ where: { tenantId: tenantA, name: 'Stock keeper' } });
    await prismaBase.role.update({ where: { id: stock.id }, data: { confirmFreeTools: ['adjust_stock'] } });
    try {
      const agent = await stockKeeper();
      expect((await runTool('shipment_receive', RECEIVE(id), agent.ctx)).status).toBe('proposed');
      // shipment_create is not locked: the same list runs it at once
      expect((await runTool('shipment_create', CREATE(), agent.ctx)).status).toBe('ok');
    } finally {
      await prismaBase.role.update({ where: { id: stock.id }, data: { confirmFreeTools: [] } });
    }
  });

  it('tenant B cannot receive tenant A\'s shipment', async () => {
    const id = await directShipment();
    const agentB = await agentOf(tenantB, { slug: `m12c-ship-b-${seq++}`, roleName: 'Stock keeper' });
    expect(await runTool('shipment_receive', RECEIVE(id), agentB.ctx)).toMatchObject({ status: 'error', error: 'Shipment not found' });
    expect((await prismaBase.inventoryShipment.findUniqueOrThrow({ where: { id } })).status).toBe('pending');
  });
});

describe('who may call', () => {
  it('Call rep (no stock cell) and Legacy MCP (tools added after it) are denied; Admin proposes', async () => {
    const rep = await agentOf(tenantA, { slug: `m12c-ship-rep-${seq++}`, roleName: 'Call rep' });
    const legacy = await agentOf(tenantA, { slug: `m12c-ship-leg-${seq++}`, roleName: 'Legacy MCP (14 tools)' });
    const admin = await agentOf(tenantA, { slug: `m12c-ship-adm-${seq++}`, roleName: 'Admin' });
    expect((await runTool('shipment_create', CREATE(), rep.ctx)).status).toBe('denied');
    expect((await runTool('shipment_create', CREATE(), legacy.ctx)).status).toBe('denied');
    expect((await runTool('shipment_receive', RECEIVE(1), legacy.ctx)).status).toBe('denied');
    expect((await runTool('shipment_create', CREATE(), admin.ctx)).status).toBe('proposed');
  });
});
