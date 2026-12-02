/**
 * Pre-launch F: the Delivery tab adds up on the closing-date basis. The partner rows sum to "All partners" (a closed order with no
 * partner gets its own row), and the failure-reason bars count the same failed and returned orders as the tiles.
 * Every order here was placed in February and closed in March, so a placed-in-range read would see none of them.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
jest.mock('../../middleware/bulkRateLimiter', () => ({
  bulkOrderRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  bulkImportRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';

let pair: TwoTenants;
const RANGE = 'from=2025-03-01&to=2025-03-31';
const placed = new Date('2025-02-05T10:00:00Z');
const closedAt = new Date('2025-03-05T10:00:00Z');

async function order(withPartner: boolean, status: 'delivered' | 'failed_delivery' | 'returned', failureReason?: 'refused' | 'not_reachable', t = pair.a) {
  const own = await prismaBase.order.findUniqueOrThrow({ where: { id: t.ids.order } });
  const created = await prismaBase.order.create({
    data: {
      customerId: own.customerId, createdAt: placed, shippingCost: 0, deliveryAddress: 'x', deliveryArea: 'Same Town',
      tenantId: t.id, ...(withPartner ? { deliveryAgentId: t.users.deliveryAgent.id } : {}), customerRepId: t.users.salesRep.id,
      subtotal: 100, totalAmount: 100, codAmount: 100, confirmedById: t.users.salesRep.id, status,
      ...(status === 'delivered' ? { deliveryDate: closedAt } : status === 'returned' ? { returnedAt: closedAt, failureReason } : { failureReason }),
    },
  });
  if (status === 'failed_delivery') {
    await prismaBase.orderHistory.create({ data: { orderId: created.id, status, changedBy: t.users.salesRep.id, createdAt: closedAt, tenantId: t.id } });
  }
}

beforeAll(async () => {
  pair = await createTwoTenants('closingbasis');
  await order(true, 'delivered'); await order(true, 'delivered'); await order(false, 'delivered');
  await order(true, 'failed_delivery', 'refused'); await order(false, 'failed_delivery');
  await order(true, 'returned', 'not_reachable'); await order(false, 'returned', 'refused');
  // Tenant B closes orders in the same window: tenant A's exact counts below prove they never leak in.
  await order(true, 'delivered', undefined, pair.b); await order(false, 'failed_delivery', 'refused', pair.b);
}, 60000);

afterAll(async () => {
  await pair.cleanup();
  await prismaBase.$disconnect();
});

describe('Delivery tab on the closing-date basis', () => {
  it('partner rows plus the No partner row equal All partners', async () => {
    const { partners } = (await request(app).get(`/api/reports/delivery?${RANGE}`).set('Authorization', `Bearer ${pair.a.users.admin.token}`)).body;
    const sum = (k: string) => partners.rows.reduce((n: number, r: any) => n + r[k], 0);
    expect(partners.total).toMatchObject({ delivered: 3, failedOrReturned: 4 });
    expect(sum('delivered')).toBe(partners.total.delivered);
    expect(sum('failedOrReturned')).toBe(partners.total.failedOrReturned);
    expect(partners.rows.find((r: any) => r.partnerId === null)).toMatchObject({ name: 'No partner', delivered: 1, failedOrReturned: 2 });
    expect(partners.rows.find((r: any) => r.partnerId === pair.a.users.deliveryAgent.id)).toMatchObject({ delivered: 2, failedOrReturned: 2 });
  });

  it('the reason bars total the failed plus returned of the tiles, no reason in the unknown bar', async () => {
    const { reasons, tiles } = (await request(app).get(`/api/reports/delivery?${RANGE}`).set('Authorization', `Bearer ${pair.a.users.admin.token}`)).body;
    expect(reasons.total).toBe(tiles.failed.value + tiles.returned.value);
    expect(Object.fromEntries(reasons.rows.map((r: any) => [r.reason, r.count]))).toEqual({ refused: 2, not_reachable: 1, unknown: 1 });
  });
});
