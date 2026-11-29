/**
 * COD-226: clear buyer IP and user agent on finished orders and their form submissions after 90 days. Real DB, two tenants.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import { prismaBase } from '../../utils/prisma';
import { clearOldBuyerNetworkData, CAPI_OUTBOX_RETENTION_DAYS } from '../../services/metaCapiEventSender';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { runInTenant } from '../../utils/tenantContext';

let pair: TwoTenants;
let customerIds: Record<string, number> = {};
const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-28T12:00:00Z');
const old = new Date(now.getTime() - (CAPI_OUTBOX_RETENTION_DAYS + 1) * DAY);
const recent = new Date(now.getTime() - 10 * DAY);
const IP = '203.0.113.7';
const UA = 'Mozilla/5.0 test';

beforeAll(async () => {
  pair = await createTwoTenants('buyernet');
  for (const t of [pair.a, pair.b]) {
    const o = await prismaBase.order.findUniqueOrThrow({ where: { id: t.ids.order }, select: { customerId: true } });
    customerIds[t.id] = o.customerId;
  }
}, 30000);
afterAll(async () => { await pair.cleanup(); await prismaBase.$disconnect(); });

const mkOrder = (tenantId: string, status: any, updatedAt: Date, extra: Record<string, unknown> = {}) =>
  prismaBase.order.create({
    data: {
      customerId: customerIds[tenantId], status, subtotal: 100, shippingCost: 0, totalAmount: 100, codAmount: 100,
      deliveryAddress: '1 Test Street', deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId,
      clientIp: IP, clientUserAgent: UA, fbc: 'fb.1.1.abc', fbp: 'fb.1.1.def', updatedAt, ...extra,
    },
  });

const mkSub = (tenantId: string, orderId: number | null, createdAt: Date) =>
  prismaBase.formSubmission.create({
    data: {
      formId: 0 + (tenantId === pair.a.id ? pair.a.ids.checkoutForm : pair.b.ids.checkoutForm), orderId,
      formData: {}, selectedPackage: {}, totalAmount: 100, ipAddress: IP, userAgent: UA, createdAt, tenantId,
    },
  });

const cleared = (o: { clientIp: string | null; clientUserAgent: string | null }) => o.clientIp === null && o.clientUserAgent === null;

describe('clearOldBuyerNetworkData', () => {
  it('clears old finished and deleted orders, keeps open, new and other-tenant orders, and changes nothing else', async () => {
    const { a, b } = pair;
    const finishedOld = [
      await mkOrder(a.id, 'delivered', old),
      await mkOrder(a.id, 'cancelled', old),
      await mkOrder(a.id, 'out_for_delivery', old, { deletedAt: old }),
    ];
    const openOld = await mkOrder(a.id, 'out_for_delivery', old);
    const finishedNew = await mkOrder(a.id, 'delivered', recent);
    const otherTenant = await mkOrder(b.id, 'delivered', old);
    const before = await prismaBase.order.findUniqueOrThrow({ where: { id: finishedOld[0].id } });

    const res = await runInTenant(a.id, () => clearOldBuyerNetworkData(a.id, now));
    expect(res.orders).toBeGreaterThanOrEqual(3);

    const get = (id: number) => prismaBase.order.findUniqueOrThrow({ where: { id } });
    for (const o of finishedOld) expect(cleared(await get(o.id))).toBe(true);
    for (const o of [openOld, finishedNew, otherTenant]) {
      const row = await get(o.id);
      expect(row.clientIp).toBe(IP);
      expect(row.clientUserAgent).toBe(UA);
    }
    const after = await get(finishedOld[0].id);
    expect({ ...after, clientIp: null, clientUserAgent: null }).toEqual({ ...before, clientIp: null, clientUserAgent: null });
    expect(after.updatedAt).toEqual(old);
    expect(after.fbc).toBe('fb.1.1.abc');
    expect(after.fbp).toBe('fb.1.1.def');
    expect(after.status).toBe('delivered');

    // second run finds nothing to clear
    const again = await runInTenant(a.id, () => clearOldBuyerNetworkData(a.id, now));
    expect(again.orders).toBe(0);
  });

  it('clears old form submissions of finished orders and of no order; keeps open-order, new and other-tenant ones', async () => {
    const { a, b } = pair;
    const fin = await mkOrder(a.id, 'returned', old, { clientIp: null, clientUserAgent: null });
    const open = await mkOrder(a.id, 'confirmed', old, { clientIp: null, clientUserAgent: null });
    const bFin = await mkOrder(b.id, 'returned', old, { clientIp: null, clientUserAgent: null });
    const clearIds = [(await mkSub(a.id, fin.id, old)).id, (await mkSub(a.id, null, old)).id];
    const keepIds = [
      (await mkSub(a.id, open.id, old)).id,
      (await mkSub(a.id, null, recent)).id,
      (await mkSub(a.id, fin.id, recent)).id,
      (await mkSub(b.id, bFin.id, old)).id,
      (await mkSub(b.id, null, old)).id,
    ];

    const res = await runInTenant(a.id, () => clearOldBuyerNetworkData(a.id, now));
    expect(res.submissions).toBeGreaterThanOrEqual(2);

    for (const id of clearIds) {
      const s = await prismaBase.formSubmission.findUniqueOrThrow({ where: { id } });
      expect(s.ipAddress).toBeNull();
      expect(s.userAgent).toBeNull();
    }
    for (const id of keepIds) {
      const s = await prismaBase.formSubmission.findUniqueOrThrow({ where: { id } });
      expect(s.ipAddress).toBe(IP);
      expect(s.userAgent).toBe(UA);
    }
  });
});
