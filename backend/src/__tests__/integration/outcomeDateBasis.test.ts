/**
 * Pre-launch D5: the manager dashboard and Reports count delivered, failed and returned orders by the date of the
 * outcome, like the agent dashboard. Orders placed weeks ago and closed today are in today's numbers, and the Overview
 * tiles and "Where orders ended up" agree.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(120_000);

let tenantId: string;
let admin: { id: number; token: string };

const ymd = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  tenantId = (await createTenant('Outcome basis', { currency: 'GHS' })).id;
  await seedTenantDefaults(tenantId);
  admin = await mkUser(tenantId, 'outadmin', 'admin');
  const agent = await mkUser(tenantId, 'outagent', 'delivery_agent');
  const customerId = (await prismaBase.customer.create({
    data: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: `+2332${String(Date.now()).slice(-8)}`, address: '3 Test Rd', state: 'Greater Accra', area: 'Accra', tenantId },
  })).id;
  const placed = new Date(Date.now() - 40 * 86_400_000);
  const mk = (status: string, extra: Record<string, unknown>) => prismaBase.order.create({
    data: { customerId, status, subtotal: 100, totalAmount: 100, codAmount: 100, deliveryAddress: '1 St', deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId, deliveryAgentId: agent.id, createdAt: placed, ...extra } as any,
  });
  for (let i = 0; i < 2; i++) await mk('delivered', { deliveryDate: new Date() });
  for (let i = 0; i < 2; i++) await mk('failed_delivery', { failureReason: 'refused' });
});

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('closed orders count on the day they closed', () => {
  it('Reports overview: success 50% (2 delivered, 2 failed) and the ended-up card says the same', async () => {
    const res = await request(app).get(`/api/reports/overview?from=${ymd(-1)}&to=${ymd(1)}`).set(bearer(admin.token));
    expect(res.status).toBe(200);
    const success = res.body.tiles.delivered.deliverySuccessRate;
    expect(success).toMatchObject({ value: 50, delivered: 2, closed: 4, basis: 'delivery' });
    const by = Object.fromEntries(res.body.endedUp.segments.map((s: any) => [s.key, s.count]));
    expect(by).toMatchObject({ delivered: 2, failed: 2, returned: 0 });
    expect(res.body.endedUp.deliverySuccessRate).toBe(50);
  });

  it('manager dashboard: delivery success reads 50%, not n/a', async () => {
    const res = await request(app).get('/api/dashboard/owner?range=today').set(bearer(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.tiles.deliverySuccessRate).toMatchObject({ value: 50, delivered: 2, closed: 4, basis: 'delivery' });
  });
});
