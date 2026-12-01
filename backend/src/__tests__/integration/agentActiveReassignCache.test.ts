/**
 * Pre-launch C1: moving an order to another delivery agent drops the cached agent analytics,
 * so the agent's "active deliveries" count is right at once (single assign and bulk assign).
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

let today: string;
let tenantId: string;
let agentA: { id: number; token: string };
let agentB: { id: number; token: string };
let admin: { id: number; token: string };
let customerId: number;

const activeOf = async (agent: { token: string }) => {
  const res = await request(app)
    .get(`/api/analytics/agent-performance?startDate=${today}&endDate=${today}`)
    .set(bearer(agent.token));
  expect(res.status).toBe(200);
  return res.body.performance[0].active as number;
};

describe('agent active count after reassign', () => {
  beforeAll(async () => {
    // Read on the run day, not when the module loads
    today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Accra' }).format(new Date());
    clearCache();
    tenantId = (await createTenant('Reassign cache')).id;
    agentA = await mkUser(tenantId, 'reassigna', 'delivery_agent');
    agentB = await mkUser(tenantId, 'reassignb', 'delivery_agent');
    admin = await mkUser(tenantId, 'reassignadmin', 'admin');
    customerId = (await makeCustomer(tenantId)).id;
  });

  beforeEach(() => clearCache());

  afterAll(async () => {
    clearCache();
    await deleteTenantRows([tenantId]);
  });

  it('single reassign moves the active count at once', async () => {
    const order = await makeOrder({ tenantId, customerId, deliveryAgentId: agentA.id, status: 'out_for_delivery' });
    expect(await activeOf(agentA)).toBe(1);
    expect(await activeOf(agentB)).toBe(0);

    const res = await request(app).patch(`/api/orders/${order.id}/assign-agent`).set(bearer(admin.token)).send({ deliveryAgentId: agentB.id });
    expect(res.status).toBe(200);

    expect(await activeOf(agentA)).toBe(0);
    expect(await activeOf(agentB)).toBe(1);
  });

  it('bulk reassign moves the active count at once', async () => {
    const o1 = await makeOrder({ tenantId, customerId, deliveryAgentId: agentB.id, status: 'out_for_delivery' });
    const o2 = await makeOrder({ tenantId, customerId, deliveryAgentId: agentB.id, status: 'out_for_delivery' });
    const before = await activeOf(agentA);
    const bBefore = await activeOf(agentB);
    expect(bBefore).toBeGreaterThanOrEqual(2);

    const res = await request(app).patch('/api/orders/bulk/assign').set(bearer(admin.token)).send({ orderIds: [o1.id, o2.id], deliveryAgentId: agentA.id });
    expect(res.status).toBe(200);

    expect(await activeOf(agentA)).toBe(before + 2);
    expect(await activeOf(agentB)).toBe(bBefore - 2);
  });
});
