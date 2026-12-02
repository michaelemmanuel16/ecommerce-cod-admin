/**
 * Pre-launch E1/E2/E4: returned orders count by their closing date even when `returnedAt` was never filled; the Orders list
 * on the delivery basis lists closed orders with no date under "All time"; Overview and Delivery agree on the outcome counts;
 * a rep sees an add-on line under its own name.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { generateAccessToken } from '../../utils/jwt';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';
import { deliveryReport, overviewReport, reportRange } from '../../services/reportsService';
import { endOfDay, startOfDay } from '../../services/kpi/dates';

jest.setTimeout(120_000);

const SUFFIX = Date.now();
const ZONE = 'Africa/Accra';
let tenantId: string;
let token: string;
let repToken: string;
let addOnOrderId: number;

beforeAll(async () => {
  tenantId = (await createTenant('Closing Basis')).id;
  const owner = await prismaBase.user.create({
    data: { email: `cb-owner-${SUFFIX}@codadmin.test`, password: 'x', firstName: 'Owner', lastName: 'C', role: 'super_admin', tenantId },
  });
  const rep = await prismaBase.user.create({
    data: { email: `cb-rep-${SUFFIX}@codadmin.test`, password: 'x', firstName: 'Rep', lastName: 'C', role: 'sales_rep', tenantId },
  });
  token = generateAccessToken({ id: owner.id, email: owner.email, role: owner.role, tenantId });
  repToken = generateAccessToken({ id: rep.id, email: rep.email, role: rep.role, tenantId });
  const customer = await prismaBase.customer.create({
    data: { firstName: 'Close', lastName: 'Basis', phoneNumber: `+2332${String(SUFFIX).slice(-8)}`, address: '1 St', state: 'Greater Accra', area: 'Accra', tenantId },
  });
  const mk = (notes: string, extra: Record<string, unknown>) => prismaBase.order.create({
    data: {
      customerId: customer.id, subtotal: 10, totalAmount: 10, codAmount: 10, tenantId, notes,
      deliveryAddress: '1 St', deliveryState: 'Greater Accra', deliveryArea: 'Accra', createdAt: new Date('2026-11-02T10:00:00Z'), ...extra,
    } as any,
  });
  await mk('delivered-nov', { status: 'delivered', deliveryDate: new Date('2026-11-10T10:00:00Z'), updatedAt: new Date('2026-11-10T10:00:00Z') });
  await mk('delivered-nodate', { status: 'delivered', deliveryDate: null, updatedAt: new Date('2026-11-10T10:00:00Z') });
  await mk('returned-set', { status: 'returned', returnedAt: new Date('2026-11-15T10:00:00Z'), updatedAt: new Date('2026-12-20T10:00:00Z') });
  const viaHistory = await mk('returned-history', { status: 'returned', returnedAt: null, updatedAt: new Date('2026-12-20T10:00:00Z') });
  await prismaBase.orderHistory.create({ data: { orderId: viaHistory.id, status: 'returned', createdAt: new Date('2026-11-12T10:00:00Z'), tenantId } });
  await mk('returned-bare', { status: 'returned', returnedAt: null, updatedAt: new Date('2026-11-20T10:00:00Z') });
  await mk('pending', { status: 'pending_confirmation' });

  // E4: an add-on line points at the main product; its own name is in metadata.upsellName
  const main = await prismaBase.product.create({ data: { name: 'Main Cream', sku: `cb-main-${SUFFIX}`, price: 10, category: 'test', stockQuantity: 10, tenantId } as any });
  const addOn = await mk('with-addon', { status: 'confirmed', customerRepId: rep.id });
  addOnOrderId = addOn.id;
  await prismaBase.orderItem.createMany({
    data: [
      { orderId: addOn.id, productId: main.id, quantity: 1, unitPrice: 10, totalPrice: 10 },
      { orderId: addOn.id, productId: main.id, quantity: 1, unitPrice: 5, totalPrice: 5, itemType: 'upsell', metadata: { upsellName: 'Add-on Tea' } },
    ] as any,
  });
}, 120_000);

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

const list = (query: Record<string, unknown>) => request(app).get('/api/orders').query({ limit: 100, ...query }).set(bearer(token));
const NOV = { startDate: '2026-11-01', endDate: '2026-11-30', dateBasis: 'delivery' };

describe('returned orders on the delivery basis (E1)', () => {
  it('counts every returned order by its return date, then its history row, then updatedAt', async () => {
    const res = await list({ ...NOV, status: 'returned' });
    expect(res.body.orders.map((o: any) => o.notes).sort()).toEqual(['returned-bare', 'returned-history', 'returned-set']);
    expect(res.body.orders.every((o: any) => o.closedAt?.startsWith('2026-11'))).toBe(true);
    const counts = await request(app).get('/api/orders/counts').query(NOV).set(bearer(token));
    expect(counts.body.byStatus.returned).toBe(3);
  });

  it('All time (no dates) lists every closed order, one with no closing date shows closedAt null, open orders stay out', async () => {
    const res = await list({ dateBasis: 'delivery' });
    const notes = res.body.orders.map((o: any) => o.notes);
    expect(notes).toEqual(expect.arrayContaining(['delivered-nodate', 'returned-set', 'returned-history', 'returned-bare', 'delivered-nov']));
    expect(notes).not.toContain('pending');
    expect(res.body.orders.find((o: any) => o.notes === 'delivered-nodate').closedAt).toBeNull();
    // with a range the order with no date is out, as before
    expect((await list(NOV)).body.orders.map((o: any) => o.notes)).not.toContain('delivered-nodate');
  });
});

describe('Overview and Delivery report the same outcomes (E2)', () => {
  it('same period, same delivered, failed and returned', async () => {
    const r = reportRange(tenantId, startOfDay('2026-11-01', ZONE), endOfDay('2026-11-30', ZONE), false);
    const overview = (await overviewReport(tenantId, r)) as any;
    const delivery = (await deliveryReport(tenantId, r)) as any;
    const seg = (k: string) => overview.endedUp.segments.find((s: any) => s.key === k).count;
    expect(seg('returned')).toBe(3);
    expect(delivery.tiles.returned.value).toBe(seg('returned'));
    expect(delivery.tiles.failed.value).toBe(seg('failed'));
    expect(delivery.tiles.deliverySuccessRate.delivered).toBe(seg('delivered'));
    expect(delivery.tiles.deliverySuccessRate.value).toBe(overview.tiles.delivered.deliverySuccessRate.value);
  });
});

describe('rep order drawer names an add-on line by its own name (E4)', () => {
  it('shows the add-on name, the main line keeps the product name', async () => {
    const res = await request(app).get(`/api/rep/orders/${addOnOrderId}/card`).set(bearer(repToken));
    const names = (res.body.data?.items ?? res.body.items ?? res.body.order?.items ?? []).map((i: any) => i.productName);
    expect(names.sort()).toEqual(['Add-on Tea', 'Main Cream']);
  });
});
