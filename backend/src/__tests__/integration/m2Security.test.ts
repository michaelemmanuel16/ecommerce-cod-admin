/**
 * M2-T18 (COD-21): security and isolation gaps left after the per-task suites. Two tenants.
 *  - a tenantId planted in the input of every one of the 14 tools (registry path and POST /mcp) is dropped before
 *    the handler runs, and the call, its audit row and its writes stay in the key's tenant
 *  - GET /api/audit-log filters and extra query keys cannot widen the scope to another tenant
 *  - mcp-keys: a planted tenantId in the body is ignored; A cannot revoke or list B keys
 *  - system user: A's system user is nobody in B; a workflow action in A uses A's system user and cannot reach B
 *  - secrets: no raw key, key hash, bearer token or password reaches any audit row after use, create and revoke
 * Already covered elsewhere (not repeated): twoTenantMcp, mcpAudit (denied rows), mcpKeys, rateLimiter, toolRegistry.
 */
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { generateAccessToken } from '../../utils/jwt';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { runInTenant, getTenantId } from '../../utils/tenantContext';
import { hashApiKey, clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { getTool, listTools, runTool } from '../../tools/registry';
import '../../tools';
import { getSystemUserId } from '../../services/systemUserService';
import { executeAction } from '../../queues/workflowQueue';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { toolAuditCount, toolAuditRows } from './helpers/callTool';
import { adminAgentContext } from './helpers/directWrite';
import { confirm } from '../../services/aiActionService';
import { makeMcpKey } from './helpers/mcpKey';
import { DEFAULT_ROLES, LEGACY_MCP_ROLE_NAME } from '../../config/defaultRoles';
import { stockUp } from './helpers/stock';

// 15 tools x two paths would trip the 30 calls a minute bucket. Plain function: resetMocks would wipe a jest.fn.
jest.mock('../../mcp/rateLimiter', () => require('./helpers/allowAllRateLimiter').allowAllRateLimiter());

jest.setTimeout(120_000);

let pair: TwoTenants;
let ownerA: string;
/** Stock locations of tenant A for the stock write tools (M12-T05). */
let stockStore: number;
let stockAgentOne: number;
let stockAgentTwo: number;
let pendingShipmentId: number;
let linkOrderId: number;

/** Every shape a caller might use to name a tenant, aimed at tenant B. */
const planted = (bId: string) => ({
  tenantId: bId,
  tenant_id: bId,
  TenantId: bId,
  tenant: { id: bId },
  where: { tenantId: bId },
  data: { tenantId: bId },
  filter: { tenant_id: bId },
});
const PLANTED_KEYS = ['tenantId', 'tenant_id', 'TenantId', 'tenant', 'where', 'data', 'filter'];

/** Valid input per tool, aimed at tenant A's own rows. */
const argsFor = (): Record<string, Record<string, unknown>> => ({
  orders_search: { limit: 5 },
  orders_summary: { period: 'month' },
  orders_update_status: { orderId: pair.a.ids.order, status: 'preparing' },
  customers_lookup: { name: 'Cust' },
  products_inventory: {},
  deliveries_active: {},
  agents_status: {},
  agents_performance: { period: 'month' },
  reps_status: {},
  reps_performance: { period: 'month' },
  analytics_daily: {},
  analytics_weekly: {},
  analytics_monthly: {},
  financial_summary: { period: 'month' },
  // Not on the Legacy MCP role: only the registry path calls it (the admin role holds payouts:create by default)
  partner_payout_record: { partnerId: pair.a.users.deliveryAgent.id, payoutDate: '2026-10-20', payoutAmount: 10, reference: 'sec-planted', lines: [{ externalOrderRef: '1', expAmount: 10 }] },
  // Links the unmatched line of the payout above to a delivered order of the same partner
  partner_payout_line_link: { partnerId: pair.a.users.deliveryAgent.id, reference: 'sec-planted', externalOrderRef: '1', orderId: linkOrderId },
  // M12 write tools: also registry path only. An Admin agent proposes each, then the change is confirmed and runs for real in A (M12-T15: a write with no role is refused).
  comment_add: { subjectType: 'order', subjectId: pair.a.ids.order, body: 'planted tenant check' },
  reminder_create: { note: 'planted tenant check', dueAt: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString(), assignedToId: pair.a.users.admin.id },
  expense_add: { category: 'Other', amount: '10', description: 'planted tenant check', expenseDate: new Date().toISOString().slice(0, 10) },
  stock_adjust: { locationId: stockStore, productId: pair.a.ids.product, newQuantity: 90, reason: 'physical_count_correction' },
  stock_allocate: { productId: pair.a.ids.product, quantity: 1, fromLocationId: stockStore, toLocationId: stockAgentOne },
  stock_transfer: { productId: pair.a.ids.product, quantity: 1, fromLocationId: stockAgentOne, toLocationId: stockAgentTwo },
  // M12 lane C (T06 to T08): also not on the Legacy MCP role. The deposit comes before the collection verify: its 10 covers part of the
  // seeded collection, and the verify then takes the 101.11 still outstanding, which is exactly the cash held left.
  shipment_create: { productId: pair.a.ids.product, quantity: 5 },
  shipment_receive: { shipmentId: pendingShipmentId, locationId: pair.a.ids.stockLocation, receivedAt: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), quantityCounted: 10, countSource: 'own_count' },
  order_update: { orderId: pair.a.ids.order, notes: 'sec-planted note' },
  order_assign: { orderId: pair.a.ids.order, customerRepId: pair.a.users.salesRep.id },
  deposit_create: { partnerId: pair.a.users.deliveryAgent.id, amount: 10, depositMethod: 'cash', referenceNumber: 'sec-planted-dep' },
  collection_verify: { collectionId: pair.a.ids.agentCollection },

});

/** The tools the Legacy MCP role holds: the POST /mcp path (the key has that role) can call only these. */
const LEGACY_TOOLS = new Set<string>(DEFAULT_ROLES.find((r) => r.name === LEGACY_MCP_ROLE_NAME)!.tools);
const LEGACY_ONLY = (calls: Record<string, Record<string, unknown>>) => Object.entries(calls).filter(([tool]) => LEGACY_TOOLS.has(tool));

const leakTokens = () => {
  const { b } = pair;
  return [b.marker, b.phone, b.slug, b.formSlug, b.users.admin.email, b.users.deliveryAgent.email, b.amount];
};

/** Wrap a tool handler to record the input it gets and the tenant it runs in. Returns the log and a restore function. */
function spyHandler(name: string) {
  const def = getTool(name)!;
  const orig = def.handler;
  const calls: Array<{ input: Record<string, unknown>; tenant: string | undefined }> = [];
  def.handler = (input, ctx, trace) => {
    calls.push({ input: input as Record<string, unknown>, tenant: getTenantId() });
    return orig(input, ctx, trace);
  };
  return { calls, restore: () => { def.handler = orig; } };
}

beforeAll(async () => {
  pair = await createTwoTenants('m2sec');
  ownerA = await superAdminToken(pair.a.id, pair.a.slug, 'owner-sec');
  // orders_update_status moves confirmed -> preparing: touches neither stock nor the ledger
  await prismaBase.order.update({ where: { id: pair.a.ids.order }, data: { status: 'confirmed' } });
  const mkAgent = async (label: string) => {
    const u = await prismaBase.user.create({ data: { email: `${label}-${pair.a.id}@codadmin.test`, password: 'x', firstName: label, lastName: 'T', role: 'delivery_agent', tenantId: pair.a.id } });
    return (await prismaBase.stockLocation.create({ data: { tenantId: pair.a.id, name: `${label} agent`, type: 'agent', userId: u.id } })).id;
  };
  stockStore = await stockUp(pair.a.id, pair.a.ids.product, 100, { name: 'Sec store' });
  stockAgentOne = await mkAgent('secone');
  stockAgentTwo = await mkAgent('sectwo');
  await stockUp(pair.a.id, pair.a.ids.product, 5, { locationId: stockAgentOne });
  // partner_payout_line_link needs a delivered order whose cash (10) the partner still holds
  const partnerId = pair.a.users.deliveryAgent.id;
  const { customerId } = await prismaBase.order.findUniqueOrThrow({ where: { id: pair.a.ids.order } });
  linkOrderId = (await prismaBase.order.create({
    data: { tenantId: pair.a.id, customerId, status: 'delivered', subtotal: 10, totalAmount: 10, codAmount: 10, deliveryAgentId: partnerId } as never,
  })).id;
  await prismaBase.agentCollection.create({ data: { tenantId: pair.a.id, orderId: linkOrderId, agentId: partnerId, amount: 10, collectionDate: new Date() } });
  await prismaBase.agentBalance.update({ where: { agentId: partnerId }, data: { currentBalance: { increment: 10 }, totalCollected: { increment: 10 } } });
  // shipment_receive needs a pending shipment of tenant A's product
  pendingShipmentId = (await prismaBase.inventoryShipment.create({
    data: { productId: pair.a.ids.product, quantity: 10, unitCost: 2, totalCost: 20, createdById: pair.a.users.admin.id, tenantId: pair.a.id },
  })).id;
}, 60_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('a planted tenantId in tool input is ignored (all 15 tools)', () => {
  it('registry path: the handler never sees a tenant key, runs in the actor tenant, and the audit rows stay in A', async () => {
    const { a, b } = pair;
    const readCtx = await adminAgentContext(a.id);
    const bRowsBefore = await toolAuditCount(b.id);
    const bOrderBefore = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });
    const calls = argsFor();
    // The four AiAction tools (M12-T09) need a key with a role; aiActionMcpTools.test.ts covers them
    expect(Object.keys(calls).sort()).toEqual(listTools().filter((t) => !t.settles).map((t) => t.name).sort());

    for (const [tool, args] of Object.entries(calls)) {
      const spy = spyHandler(tool);
      try {
        const aBefore = (await toolAuditRows(a.id, tool)).length;
        const isWrite = getTool(tool)!.kind === 'write';
        const sent = { ...args, ...planted(b.id) };
        let res: { status: string } = await runTool(tool as never, sent, readCtx);
        if (isWrite) {
          // The proposal is held in tenant A (the stored input is the raw call; the confirm parses it again and the handler sees no tenant key)
          expect({ tool, status: res.status }).toEqual({ tool, status: 'proposed' });
          const stored = await prismaBase.aiAction.findUniqueOrThrow({ where: { id: (res as { actionId: string }).actionId } });
          expect({ tool, tenant: stored.tenantId }).toEqual({ tool, tenant: a.id });
          res = await confirm(a.id, stored.id, { id: readCtx.actorId, channel: 'mcp' });
          expect({ tool, status: res.status }).toEqual({ tool, status: 'done' });
        } else {
          expect({ tool, status: res.status }).toEqual({ tool, status: 'ok' });
        }
        expect(spy.calls).toHaveLength(1);
        expect({ tool, keys: Object.keys(spy.calls[0].input).filter((k) => PLANTED_KEYS.includes(k)) }).toEqual({ tool, keys: [] });
        expect({ tool, tenant: spy.calls[0].tenant }).toEqual({ tool, tenant: a.id });
        expect({ tool, leaked: leakTokens().filter((t) => JSON.stringify(res).includes(t)) }).toEqual({ tool, leaked: [] });
        // A write has two rows: the proposal, then the confirmed run
        expect((await toolAuditRows(a.id, tool)).length - aBefore).toBe(isWrite ? 2 : 1);
      } finally {
        spy.restore();
      }
    }
    expect(await toolAuditCount(b.id)).toBe(bRowsBefore);
    const bOrderAfter = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });
    expect(bOrderAfter.status).toBe(bOrderBefore.status);
    expect(bOrderAfter.updatedAt).toEqual(bOrderBefore.updatedAt);
  });

  it('POST /mcp: the same planted input leaves the call, its row and its write in the key tenant', async () => {
    const { a, b } = pair;
    await prismaBase.order.update({ where: { id: a.ids.order }, data: { status: 'confirmed' } });
    const bRowsBefore = await toolAuditCount(b.id);
    let id = 0;
    for (const [tool, args] of LEGACY_ONLY(argsFor())) {
      const spy = spyHandler(tool);
      try {
        const aBefore = (await toolAuditRows(a.id, tool)).length;
        const res = await request(app)
          .post('/mcp')
          .set('Authorization', `Bearer ${a.mcpKey}`)
          .set('Content-Type', 'application/json')
          .send({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: tool, arguments: { ...args, ...planted(b.id) } } });
        expect(res.status).toBe(200);
        const text = JSON.stringify(res.body);
        expect({ tool, isError: !!res.body.result?.isError, text: res.body.result?.isError ? text : '' }).toEqual({ tool, isError: false, text: '' });
        expect({ tool, tenant: spy.calls.map((c) => c.tenant) }).toEqual({ tool, tenant: [a.id] });
        expect(Object.keys(spy.calls[0].input).filter((k) => PLANTED_KEYS.includes(k))).toEqual([]);
        expect({ tool, leaked: leakTokens().filter((t) => text.includes(t)) }).toEqual({ tool, leaked: [] });
        expect((await toolAuditRows(a.id, tool)).length - aBefore).toBe(1);
      } finally {
        spy.restore();
      }
    }
    expect(await toolAuditCount(b.id)).toBe(bRowsBefore);
  });

  it("orders_update_status with B's order id and a planted B tenantId is not found and B's order is untouched", async () => {
    const { a, b } = pair;
    const before = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });
    const bRowsBefore = await toolAuditCount(b.id);
    const input = { orderId: b.ids.order, status: 'cancelled', ...planted(b.id) };

    // An Admin agent proposes first: the preview finds no such order in A and nothing is saved (5 keys per tenant: one agent here)
    const reg = await runTool('orders_update_status', input, await adminAgentContext(a.id));
    expect(reg).toMatchObject({ status: 'error', error: expect.stringMatching(/not found/i) });

    const http = await request(app).post('/mcp').set('Authorization', `Bearer ${a.mcpKey}`).set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'orders_update_status', arguments: input } });
    expect(http.body.result.isError).toBe(true);
    expect(http.body.result.content[0].text).toMatch(/not found/i);

    const after = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });
    expect({ status: after.status, updatedAt: after.updatedAt }).toEqual({ status: before.status, updatedAt: before.updatedAt });
    expect(await prismaBase.orderHistory.count({ where: { orderId: b.ids.order, status: 'cancelled' } })).toBe(0);
    expect(await toolAuditCount(b.id)).toBe(bRowsBefore); // the error rows are A's
  });

  it('a denied call with a planted tenantId writes its denied row in the key tenant, none in B', async () => {
    const { a, b } = pair;
    const { key, userId, roleId } = await makeMcpKey(a.id, { slug: 'sec-callrep', userRole: 'admin', roleName: 'Call rep' });
    const aBefore = (await toolAuditRows(a.id, 'financial_summary')).length;
    const bRowsBefore = await toolAuditCount(b.id);
    const res = await request(app).post('/mcp').set('Authorization', `Bearer ${key}`).set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'financial_summary', arguments: { period: 'month', ...planted(b.id) } } });
    expect(res.body.result.isError).toBe(true);
    expect(res.body.result.content[0].text).toMatch(/role does not include/i);
    const rows = await toolAuditRows(a.id, 'financial_summary');
    expect(rows.length - aBefore).toBe(1);
    expect(rows.at(-1)).toMatchObject({ tenantId: a.id, userId, roleId, channel: 'mcp' });
    expect(rows.at(-1)!.metadata).toMatchObject({ status: 'denied' });
    expect(await toolAuditCount(b.id)).toBe(bRowsBefore);
  });
});

describe('GET /api/audit-log: filters cannot widen the scope', () => {
  const MARK = 'sec-widen';

  beforeAll(async () => {
    for (const t of [pair.a, pair.b]) {
      await prismaBase.auditLog.create({
        data: {
          tenantId: t.id, userId: t.users.admin.id, actorKind: 'ai_agent', channel: 'mcp', action: 'tool_call',
          resource: 'tool', resourceId: 'orders_search', metadata: { tool: 'orders_search', status: 'ok', marker: t.marker, note: MARK },
        },
      });
    }
  });

  const get = (qs: string, headers: Record<string, string> = {}) =>
    request(app).get(`/api/audit-log?${qs}`).set(bearer(pair.a.users.admin.token)).set(headers);

  it("tenant keys in the query or headers, and B's actor id, return no B row", async () => {
    const { a, b } = pair;
    const attempts: Array<[string, Record<string, string>]> = [
      [`tenantId=${b.id}&limit=200`, {}],
      [`tenant_id=${b.id}&limit=200`, {}],
      [`tenant=${b.slug}&limit=200`, {}],
      ['limit=200', { 'X-Tenant-Id': b.id }],
      ['limit=200', { 'X-Tenant': b.slug }],
      [`where[tenantId]=${b.id}&limit=200`, {}],
      [`actorId=${b.users.admin.id}&limit=200`, {}],
      [`actorId=${b.users.admin.id}&tool=orders_search&channel=mcp&limit=200`, {}],
      [`tool=orders_search&channel=mcp&limit=200`, {}],
    ];
    for (const [qs, headers] of attempts) {
      const res = await get(qs, headers);
      expect({ qs, status: res.status }).toEqual({ qs, status: 200 });
      expect({ qs, other: JSON.stringify(res.body).includes(b.marker) }).toEqual({ qs, other: false });
      expect({ qs, foreign: res.body.logs.filter((r: any) => r.tenantId !== a.id).length }).toEqual({ qs, foreign: 0 });
      expect({ qs, total: res.body.pagination.total }).toEqual({ qs, total: await prismaBase.auditLog.count({ where: { tenantId: a.id, ...filterOf(qs) } }) });
    }
    // sanity: the scan can fail, A does see its own row
    expect(JSON.stringify((await get('tool=orders_search&channel=mcp&limit=200')).body)).toContain(a.marker);
  });

  /** The part of a query that narrows a tenant-A listing (the rest must change nothing). */
  function filterOf(qs: string) {
    const p = new URLSearchParams(qs);
    return {
      ...(p.get('actorId') && { userId: Number(p.get('actorId')) }),
      ...(p.get('channel') && { channel: p.get('channel') as any }),
      ...(p.get('tool') && { resourceId: p.get('tool')! }),
    };
  }

  it('B sees only B rows with the same attempts aimed at A', async () => {
    const { a, b } = pair;
    const res = await request(app).get(`/api/audit-log?tenantId=${a.id}&actorId=${a.users.admin.id}&limit=200`).set(bearer(b.users.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.logs).toHaveLength(0);
    const all = await request(app).get('/api/audit-log?limit=200').set(bearer(b.users.admin.token)).set('X-Tenant-Id', a.id);
    expect(JSON.stringify(all.body)).not.toContain(a.marker);
  });
});

describe('MCP keys: tenant isolation of the API', () => {
  it('a planted tenantId in the create body is ignored: the key and its audit row are A', async () => {
    const { a, b } = pair;
    const role = (await prismaBase.role.findFirstOrThrow({ where: { tenantId: a.id, name: 'Delivery' } })).id;
    const res = await request(app).post('/api/mcp-keys').set(bearer(ownerA)).send({ label: 'planted', roleId: role, tenantId: b.id, tenant_id: b.id });
    expect(res.status).toBe(201);
    const row = await prismaBase.mcpApiKey.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.tenantId).toBe(a.id);
    const audit = await prismaBase.auditLog.findMany({ where: { resource: 'mcp_key', resourceId: res.body.id } });
    expect(audit.map((r) => r.tenantId)).toEqual([a.id]);
  });

  it("A's owner cannot list, revoke or role-assign against B's key", async () => {
    const { a, b } = pair;
    const bKey = await makeMcpKey(b.id, { slug: 'sec-bkey', roleName: 'Owner' });
    const list = await request(app).get('/api/mcp-keys').set(bearer(ownerA));
    expect(JSON.stringify(list.body)).not.toContain(bKey.keyId);
    expect((await request(app).delete(`/api/mcp-keys/${bKey.keyId}`).set(bearer(ownerA))).status).toBe(404);
    expect((await prismaBase.mcpApiKey.findUniqueOrThrow({ where: { id: bKey.keyId } })).revokedAt).toBeNull();
    // B's role and B's ai_agent user cannot be given to an A key
    const aRole = (await prismaBase.role.findFirstOrThrow({ where: { tenantId: a.id, name: 'Delivery' } })).id;
    const bad = await request(app).post('/api/mcp-keys').set(bearer(ownerA)).send({ label: 'x-user', roleId: aRole, userId: bKey.userId });
    expect(bad.status).toBe(400);
    // and B's key still works for B only
    clearAuthCache();
    const call = await request(app).post('/mcp').set('Authorization', `Bearer ${bKey.key}`).set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'customers_lookup', arguments: { name: 'Cust' } } });
    expect(call.body.result.isError).not.toBe(true);
    expect(JSON.stringify(call.body)).toContain(b.marker);
    expect(JSON.stringify(call.body)).not.toContain(a.marker);
  });
});

describe('system user isolation', () => {
  it("A's system user is nobody in B: a tool call as that actor in B is denied and changes nothing", async () => {
    const { a, b } = pair;
    const sysA = await getSystemUserId(a.id);
    expect(await runInTenant(b.id, () => getSystemUserId(a.id))).toBe(sysA); // an explicit tenant argument wins over the context
    expect(sysA).not.toBe(await getSystemUserId(b.id));
    const before = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });

    const res = await runTool('orders_update_status', { orderId: b.ids.order, status: 'cancelled' },
      { tenantId: b.id, actorId: sysA, actorKind: 'system', roleId: null, channel: 'mcp' });
    expect(res.status).toBe('denied');
    const after = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });
    expect(after.status).toBe(before.status);
    const rows = await toolAuditRows(b.id, 'orders_update_status');
    expect(rows.at(-1)).toMatchObject({ tenantId: b.id, userId: sysA });
    expect(rows.at(-1)!.metadata).toMatchObject({ status: 'denied' });
  });

  it("a workflow action in A moves A's order as A's system user, and cannot move B's order", async () => {
    const { a, b } = pair;
    const order = await prismaBase.order.create({
      data: { customerId: a.ids.customer, status: 'confirmed', subtotal: 10, totalAmount: 10, tenantId: a.id } as any,
    });
    const sysA = await getSystemUserId(a.id);
    const sysB = await getSystemUserId(b.id);
    const bBefore = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });

    await runInTenant(a.id, () => executeAction({ type: 'update_order', config: { status: 'preparing' } }, { orderId: order.id }));
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('preparing');
    const history = await prismaBase.orderHistory.findMany({ where: { orderId: order.id, status: 'preparing' } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ actorKind: 'system', changedBy: sysA });
    expect(history[0].changedBy).not.toBe(sysB);

    await expect(runInTenant(a.id, () =>
      executeAction({ type: 'update_order', config: { status: 'cancelled' } }, { orderId: b.ids.order }))).rejects.toThrow();
    const bAfter = await prismaBase.order.findUniqueOrThrow({ where: { id: b.ids.order } });
    expect({ status: bAfter.status, updatedAt: bAfter.updatedAt }).toEqual({ status: bBefore.status, updatedAt: bBefore.updatedAt });
    expect(await prismaBase.orderHistory.count({ where: { orderId: b.ids.order, changedBy: sysA } })).toBe(0);
  });
});

describe('secrets never reach an audit row', () => {
  it('after a key is created, used with secrets in the input, errors, and is revoked, no row of the tenant holds a secret', async () => {
    const { a } = pair;
    const role = (await prismaBase.role.findFirstOrThrow({ where: { tenantId: a.id, name: 'Owner' } })).id;
    const created = await request(app).post('/api/mcp-keys').set(bearer(ownerA)).send({ label: 'Secret scan', roleId: role });
    expect(created.status).toBe(201);
    const rawKey: string = created.body.key;
    const hash = hashApiKey(rawKey);
    const password = 'Sup3rS3cretPassw0rd!';
    const jwt = generateAccessToken({ id: 1, email: 'x@codadmin.test', role: 'admin', tenantId: a.id });

    const call = (name: string, args: Record<string, unknown>) =>
      request(app).post('/mcp').set('Authorization', `Bearer ${rawKey}`).set('Content-Type', 'application/json')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    await call('orders_search', { search: rawKey });                                  // the key as a value
    await call('orders_search', { search: hash });                                    // its hash as a value
    await call('orders_search', { search: `Bearer ${rawKey}`, authorization: `Bearer ${rawKey}`, password, token: jwt, apiKey: rawKey });
    await call('orders_summary', { period: 'decade', password, headers: { Authorization: `Bearer ${rawKey}` } }); // invalid
    await call('orders_update_status', { orderId: 999999999, status: 'preparing', notes: `token ${jwt}` });         // error
    await call('no_such_tool', { password, key: rawKey });                                                       // unknown tool

    expect((await request(app).delete(`/api/mcp-keys/${created.body.id}`).set(bearer(ownerA))).status).toBe(200);

    const rows = await prismaBase.auditLog.findMany({ where: { tenantId: a.id } });
    expect(rows.some((r) => (r.metadata as any)?.tool === 'orders_search')).toBe(true);
    const stored = JSON.stringify(rows);
    for (const secret of [rawKey, hash, `Bearer ${rawKey}`, password, jwt, created.body.keyPrefix + rawKey.slice(12, 20)]) {
      expect({ leaked: stored.includes(secret) ? secret.slice(0, 12) : null }).toEqual({ leaked: null });
    }
    expect(stored).not.toContain('keyHash');

    // and the list API that serves those rows
    const list = await request(app).get('/api/audit-log?limit=200').set(bearer(pair.a.users.admin.token));
    const text = JSON.stringify(list.body);
    for (const secret of [rawKey, hash, password, jwt]) expect(text).not.toContain(secret);
  });
});
