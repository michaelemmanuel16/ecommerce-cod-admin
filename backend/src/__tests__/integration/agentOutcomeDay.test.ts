/**
 * Pre-launch A2: a delivery agent's lists and dashboard count an order on the day it finished, not the day it was placed.
 * An order placed three days ago and delivered or failed today shows in today's Done list, the dashboard counts and the
 * status chart. The analytics cache also never hands one person's answer to another (the agent sees only their own row).
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { createTenant, mkUser, deleteTenantRows } from './helpers/twoTenants';
import { makeCustomer, makeOrder } from './helpers/kpiOrders';
import { bearer } from './helpers/superAdminToken';
import { clearCache } from '../../middleware/cache';

jest.setTimeout(120_000);

const DAY = 86_400_000;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Accra' }).format(new Date());
let tenantId: string;
let agent: { id: number; token: string };
let admin: { id: number; token: string };
let ids: { delivered: number; failed: number; active: number; old: number };

describe('agent outcome day', () => {
  beforeAll(async () => {
    clearCache();
    tenantId = (await createTenant('Outcome day')).id;
    agent = await mkUser(tenantId, 'outagent', 'delivery_agent');
    admin = await mkUser(tenantId, 'outadmin', 'admin');
    const customerId = (await makeCustomer(tenantId)).id;
    const placed = new Date(Date.now() - 3 * DAY);
    const base = { tenantId, customerId, deliveryAgentId: agent.id, createdAt: placed };
    ids = {
      delivered: (await makeOrder({ ...base, status: 'delivered', deliveryDate: new Date() })).id,
      failed: (await makeOrder({ ...base, status: 'failed_delivery' })).id,
      active: (await makeOrder({ ...base, status: 'out_for_delivery' })).id,
      old: (await makeOrder({ ...base, status: 'delivered', deliveryDate: new Date(Date.now() - 3 * DAY), updatedAt: placed })).id,
    };
  });

  afterAll(async () => {
    clearCache();
    await deleteTenantRows([tenantId]);
  });

  const range = `startDate=${today}&endDate=${today}`;

  it('the Done list has what finished today, and not an older delivery', async () => {
    const res = await request(app).get(`/api/deliveries/agent-orders?${range}`).set(bearer(agent.token));
    expect(res.status).toBe(200);
    const got = res.body.deliveries.map((d: any) => d.orderId).sort();
    expect(got).toEqual([ids.delivered, ids.failed, ids.active].sort());
    expect(res.body.statusCounts.delivered).toBe(1);
    expect(res.body.statusCounts.failed_delivery).toBe(1);

    const done = await request(app).get(`/api/deliveries/agent-orders?${range}&status=delivered,failed_delivery`).set(bearer(agent.token));
    expect(done.body.deliveries.map((d: any) => d.orderId).sort()).toEqual([ids.delivered, ids.failed].sort());
  });

  it('the dashboard counts and the status chart match', async () => {
    const perf = await request(app).get(`/api/analytics/agent-performance?${range}`).set(bearer(agent.token));
    expect(perf.status).toBe(200);
    expect(perf.body.performance).toHaveLength(1);
    expect(perf.body.performance[0]).toMatchObject({ userId: agent.id, completed: 1, failed: 1, active: 1, deliverySuccessRate: 50 });

    const dist = await request(app).get(`/api/analytics/status-distribution?${range}`).set(bearer(agent.token));
    const byStatus = Object.fromEntries(dist.body.distribution.map((r: any) => [r.status, r.count]));
    expect(byStatus).toEqual({ delivered: 1, failed_delivery: 1, out_for_delivery: 1 });
  });

  it('the cache never gives an agent the answer another user got first', async () => {
    const url = `/api/analytics/agent-performance?${range}&x=cache`;
    const asAdmin = await request(app).get(url).set(bearer(admin.token));
    expect(asAdmin.status).toBe(200);
    const asAgent = await request(app).get(url).set(bearer(agent.token));
    expect(asAgent.body.performance.map((p: any) => p.userId)).toEqual([agent.id]);
  });

  it('clearCache("/api/analytics") drops the cached agent answer', async () => {
    const url = `/api/analytics/agent-performance?${range}&x=clear`;
    const before = await request(app).get(url).set(bearer(agent.token));
    expect(before.body.performance[0].completed).toBe(1);
    const customerId = (await makeCustomer(tenantId)).id;
    await makeOrder({ tenantId, customerId, deliveryAgentId: agent.id, status: 'delivered', deliveryDate: new Date() });
    expect((await request(app).get(url).set(bearer(agent.token))).body.performance[0].completed).toBe(1); // still cached
    clearCache('/api/analytics');
    expect((await request(app).get(url).set(bearer(agent.token))).body.performance[0].completed).toBe(2);
  });
});
