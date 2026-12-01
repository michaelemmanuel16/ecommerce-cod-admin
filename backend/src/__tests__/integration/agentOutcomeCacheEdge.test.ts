/**
 * Pre-launch A3: (1) a failed delivery drops the cached agent analytics, so the agent sees the new failed count at once;
 * (2) an outcome at 23:59:59.999 store time is counted once, on its own day, by both the dashboard (agentOutcomes, [from, to))
 * and the Done list (deliveryService, [gte, lte]). 00:00:00.000 of the next day belongs to the next day.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { createTenant, mkUser, deleteTenantRows } from './helpers/twoTenants';
import { makeCustomer, makeOrder } from './helpers/kpiOrders';
import { bearer } from './helpers/superAdminToken';
import { clearCache } from '../../middleware/cache';

jest.setTimeout(120_000);

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Accra' }).format(new Date());
let tenantId: string;
let agent: { id: number; token: string };
let admin: { id: number; token: string };
let customerId: number;

describe('agent outcome cache and day edge', () => {
  beforeAll(async () => {
    clearCache();
    tenantId = (await createTenant('Outcome edge')).id;
    agent = await mkUser(tenantId, 'edgeagent', 'delivery_agent');
    admin = await mkUser(tenantId, 'edgeadmin', 'admin');
    customerId = (await makeCustomer(tenantId)).id;
  });

  // Each test reads the analytics API, so each one starts with an empty cache
  beforeEach(() => clearCache());

  afterAll(async () => {
    clearCache();
    await deleteTenantRows([tenantId]);
  });

  it('a failed delivery shows in the agent dashboard right away (no stale cache)', async () => {
    const order = await makeOrder({ tenantId, customerId, deliveryAgentId: agent.id, status: 'out_for_delivery' });
    const url = `/api/analytics/agent-performance?startDate=${today}&endDate=${today}`;
    const before = await request(app).get(url).set(bearer(agent.token));
    expect(before.status).toBe(200);
    expect(before.body.performance[0].failed).toBe(0);

    const fail = await request(app)
      .patch(`/api/orders/${order.id}/status`)
      .set(bearer(admin.token))
      .send({ status: 'failed_delivery', failureReason: 'not_reachable' });
    expect(fail.status).toBe(200);

    const after = await request(app).get(url).set(bearer(agent.token));
    expect(after.status).toBe(200);
    expect(after.body.performance[0].failed).toBe(1);
  });

  it('an order at 23:59:59.999 is on its own day in the dashboard and the Done list, and 00:00:00.000 is the next day', async () => {
    // Fixed past dates on purpose: the day boundary is exact and the result never depends on the run day.
    // The test tenant uses Africa/Accra (UTC+0 all year), so UTC midnight is store midnight.
    // If the tenant time zone changes, move these times to that zone's midnight.
    const lastMs = await makeOrder({ tenantId, customerId, deliveryAgentId: agent.id, status: 'delivered', deliveryDate: new Date('2026-11-20T23:59:59.999Z') });
    const firstMs = await makeOrder({ tenantId, customerId, deliveryAgentId: agent.id, status: 'delivered', deliveryDate: new Date('2026-11-21T00:00:00.000Z') });
    const day = (d: string) => `startDate=${d}&endDate=${d}`;

    for (const [d, expected] of [['2026-11-20', lastMs.id], ['2026-11-21', firstMs.id]] as const) {
      const perf = await request(app).get(`/api/analytics/agent-performance?${day(d)}`).set(bearer(agent.token));
      expect(perf.status).toBe(200);
      expect(perf.body.performance[0].completed).toBe(1);
      const list = await request(app).get(`/api/deliveries/agent-orders?${day(d)}&status=delivered`).set(bearer(agent.token));
      expect(list.status).toBe(200);
      expect(list.body.deliveries.map((x: any) => x.orderId)).toEqual([expected]);
    }
  });
});
