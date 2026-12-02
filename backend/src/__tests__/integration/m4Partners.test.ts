/**
 * M4-T36 (COD-46 part 1): the partner gaps that deliveryPartners*, deliveryProofAttempts and kpiPartners leave open.
 * Already held elsewhere: the fixture rows 926 / 376 / 402 / 148 / 48% and the row identity (deliveryPartnersFixtureApi),
 * failure reasons 402 (same file), the away partner skipped (deliveryPartnersWrite), manual assign of a blocked partner
 * (ordersMutationApi), region normalisation on order create and the review list (deliveryPartnersWrite), proof roles
 * and tenants (deliveryProofAttempts, deliveryPartnersTwoTenant).
 * Here: blocked, away and deactivated partners against the real database, a row with every kind of order, a store in
 * another country, the review list's own filters, and the proof routes with no token.
 */
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import assignmentService from '../../services/assignmentService';
import { executeAction } from '../../queues/workflowQueue';
import { normalizeOrderRegion } from '../../services/regionService';
import { getRegionsForCountry } from '../../utils/regions';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(120_000);

const WIDE = 'from=2020-01-01&to=2100-01-01';
let tenantId: string;
let ngTenantId: string;
let customerId: number;
let ngCustomerId: number;
let admin: { id: number; token: string };
const P: Record<string, number> = {};

const mkPartner = (label: string, extra: Record<string, unknown> = {}) =>
  mkUser(tenantId, label, 'delivery_agent', extra).then((u) => { P[label] = u.id; return u; });
const mkOrder = (status: string, agent: number | null, extra: Record<string, unknown> = {}, tenant = tenantId, customer = customerId) =>
  prismaBase.order.create({
    data: {
      customerId: customer, status, subtotal: 10, totalAmount: 10, codAmount: 10, deliveryAddress: '1 St',
      deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId: tenant, ...(agent ? { deliveryAgentId: agent } : {}), ...extra,
    } as any,
  }).then((o) => o.id);

beforeAll(async () => {
  tenantId = (await createTenant('M4 Partners', { currency: 'GHS' })).id;
  ngTenantId = (await createTenant('M4 Partners NG', { currency: 'NGN' })).id;
  await seedTenantDefaults(tenantId);
  await seedTenantDefaults(ngTenantId);
  const customer = (tenant: string, phone: string) => prismaBase.customer.create({
    data: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: phone, address: '3 Test Rd', state: 'Greater Accra', area: 'Accra', tenantId: tenant },
  }).then((c) => c.id);
  const stamp = String(Date.now()).slice(-8);
  customerId = await customer(tenantId, `+2332${stamp}`);
  ngCustomerId = await customer(ngTenantId, `+2348${stamp}`);
  admin = await mkUser(tenantId, 'admin', 'admin');

  // Assignment pool: only "ok" may be picked.
  await mkPartner('ok');
  await mkPartner('blocked');
  await mkPartner('away', { isAvailable: false });
  await mkPartner('gone', { isActive: false });
  for (const label of ['ok', 'blocked', 'away', 'gone']) {
    await prismaBase.agentBalance.create({ data: { agentId: P[label], isBlocked: label === 'blocked', tenantId } });
  }
}, 60_000);

afterAll(async () => {
  await deleteTenantRows([tenantId, ngTenantId]);
  await prismaBase.$disconnect();
});

describe('assignment skips blocked, away and deactivated partners (real database)', () => {
  const pool = () => runInTenant(tenantId, () => assignmentService.getUsersByRole('delivery_agent'));

  // A partner with no AgentBalance row counts as not blocked.
  it('getUsersByRole returns the available partners and leaves out the blocked, away and deactivated ones', async () => {
    const ids = (await pool()).map((u) => u.id);
    expect(ids).toContain(P.ok);
    for (const label of ['blocked', 'away', 'gone']) expect([label, ids.includes(P[label])]).toEqual([label, false]);
  });

  it('selectDeliveryAgentForArea picks an available partner and never a blocked, away or deactivated one', async () => {
    const picked = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const u = await runInTenant(tenantId, () => assignmentService.selectDeliveryAgentForArea('Accra'));
      if (u) picked.add(u.id);
    }
    expect(picked.size).toBeGreaterThan(0);
    for (const label of ['blocked', 'away', 'gone']) expect([label, picked.has(P[label])]).toEqual([label, false]);
  });

  it('a workflow assign_user action with only a blocked partner assigns nobody and leaves the order alone', async () => {
    const orderId = await mkOrder('confirmed', null);
    const action = { type: 'assign_user', config: { userType: 'delivery_agent', distributionMode: 'weighted', assignments: [{ userId: P.blocked, weight: 1 }] } };
    expect((await runInTenant(tenantId, () => executeAction(action, { orderId }))).assigned).toBe(0);
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryAgentId).toBeNull();
  });

  // A blocked partner is skipped like an away one: the next partner is chosen.
  it('a workflow assign_user action skips a blocked partner and assigns the next one', async () => {
    const orderId = await mkOrder('confirmed', null);
    const action = { type: 'assign_user', config: { userType: 'delivery_agent', distributionMode: 'weighted', assignments: [{ userId: P.blocked, weight: 1 }, { userId: P.ok, weight: 1 }] } };
    await runInTenant(tenantId, () => executeAction(action, { orderId }));
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryAgentId).toBe(P.ok);
  });
});

describe('partner row with every kind of order', () => {
  it('delivered + failed or returned + out now = assigned; orders not yet sent out show apart; the total adds the rows', async () => {
    const mix = await mkPartner('mix');
    const solo = await mkPartner('solo');
    await prismaBase.agentBalance.create({ data: { agentId: mix.id, isBlocked: false, tenantId } });
    const now = new Date();
    for (let i = 0; i < 3; i++) await mkOrder('delivered', mix.id, { deliveryDate: now });
    for (let i = 0; i < 2; i++) await mkOrder('failed_delivery', mix.id, { failureReason: i ? 'refused' : 'not_reachable' });
    await mkOrder('returned', mix.id, { failureReason: 'refused', returnedAt: now });
    for (let i = 0; i < 2; i++) await mkOrder('out_for_delivery', mix.id);
    await mkOrder('confirmed', mix.id);
    await mkOrder('delivered', solo.id, { deliveryDate: now });

    const res = await request(app).get(`/api/delivery-partners?${WIDE}`).set(bearer(admin.token));
    expect(res.status).toBe(200);
    const row = res.body.rows.find((r: any) => r.partnerId === mix.id);
    expect(row).toMatchObject({ assigned: 8, delivered: 3, failed: 2, returned: 1, failedOrReturned: 3, outNow: 2, notYetDispatched: 1 });
    for (const r of [...res.body.rows, res.body.total]) {
      expect([r.partnerId ?? 'total', r.delivered + r.failedOrReturned + r.outNow]).toEqual([r.partnerId ?? 'total', r.assigned]);
    }
    const sum = (k: string) => res.body.rows.reduce((s: number, r: any) => s + r[k], 0);
    for (const k of ['assigned', 'delivered', 'failedOrReturned', 'outNow']) expect([k, res.body.total[k]]).toEqual([k, sum(k)]);
  });

  it('counts orders closed in the range: an order placed last month and delivered today is in the table, the success rate and the delivered tile; cash is the partner balances', async () => {
    const late = await mkPartner('late');
    await prismaBase.agentBalance.create({ data: { agentId: late.id, isBlocked: false, tenantId, currentBalance: 250, totalCollected: 250, totalDeposited: 0 } });
    const now = new Date();
    const lastMonth = new Date(now.getTime() - 40 * 86_400_000);
    await mkOrder('delivered', late.id, { createdAt: lastMonth, deliveryDate: now });
    await mkOrder('delivered', late.id, { createdAt: lastMonth, deliveryDate: now });
    await mkOrder('failed_delivery', late.id, { createdAt: lastMonth, failureReason: 'refused' }); // closed today: updatedAt is now
    await mkOrder('delivered', late.id, { createdAt: now, deliveryDate: lastMonth }); // placed today, closed last month: not in this range
    const from = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const to = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);

    const list = await request(app).get(`/api/delivery-partners?from=${from}&to=${to}`).set(bearer(admin.token));
    const row = list.body.rows.find((r: any) => r.partnerId === late.id);
    expect(row).toMatchObject({ assigned: 3, delivered: 2, failed: 1, returned: 0, failedOrReturned: 1 });
    expect(row.deliverySuccessRate.value).toBe(66.7);
    expect(row.deliverySuccessRate.dateBasis).toBe('delivery');

    const sum = await request(app).get(`/api/delivery-partners/summary?from=${from}&to=${to}`).set(bearer(admin.token));
    const total = list.body.total;
    expect(sum.body.deliverySuccess.rate.value).toBe(total.deliverySuccessRate.value); // tile and table agree
    expect(sum.body.deliverySuccess.rate.value).not.toBeNull();
    expect(sum.body.delivered.orders).toBeGreaterThanOrEqual(2);
    expect(sum.body.cash).toMatchObject({ value: expect.any(String), partners: expect.any(Number) });
    expect(Number(sum.body.cash.value)).toBeGreaterThanOrEqual(250);
  });

  it('a deactivated partner shows while it holds cash or has orders out, and the Out now and Delivered tiles equal the table total', async () => {
    const holder = await mkPartner('vdl-cash', { isActive: false });
    const outer = await mkPartner('vdl-out', { isActive: false });
    await prismaBase.agentBalance.create({ data: { agentId: holder.id, isBlocked: false, tenantId, currentBalance: 330, totalCollected: 330, totalDeposited: 0 } });
    await mkOrder('out_for_delivery', outer.id);
    const now = new Date();
    const from = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const to = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);

    const list = await request(app).get(`/api/delivery-partners?from=${from}&to=${to}`).set(bearer(admin.token));
    const ids = list.body.rows.map((r: any) => r.partnerId);
    expect(ids).toContain(holder.id);
    expect(ids).toContain(outer.id);
    expect(list.body.rows.find((r: any) => r.partnerId === holder.id)).toMatchObject({ isActive: false, cashHeld: '330.00' });
    expect(ids).not.toContain(P.gone); // deactivated, no orders, no cash: stays hidden

    const sum = await request(app).get(`/api/delivery-partners/summary?from=${from}&to=${to}`).set(bearer(admin.token));
    expect(sum.body.outNow.orders).toBe(list.body.total.outNow);
    expect(sum.body.delivered.orders).toBe(list.body.total.delivered);
  });

  it('failure reasons count orders closed in the range, like the table; cash held is the partner balance and oldest unpaid the age of its oldest open delivered order', async () => {
    const p = await mkPartner('reasons');
    await prismaBase.agentBalance.create({ data: { agentId: p.id, isBlocked: false, tenantId, currentBalance: 420, totalCollected: 420, totalDeposited: 0 } });
    const DAY = 86_400_000;
    const now = new Date();
    const old = new Date(now.getTime() - 40 * DAY);
    await mkOrder('failed_delivery', p.id, { createdAt: old, failureReason: 'refused' }); // placed long ago, failed today
    await mkOrder('returned', p.id, { createdAt: old, failureReason: 'not_reachable', returnedAt: now });
    const failedBefore = await mkOrder('failed_delivery', p.id, { createdAt: now, failureReason: 'refused' }); // placed today, failed 40 days ago
    await prismaBase.order.update({ where: { id: failedBefore }, data: { updatedAt: old } });
    // two open delivered orders, 6 and 2 days old
    for (const daysAgo of [6, 2]) {
      const orderId = await mkOrder('delivered', p.id, { deliveryDate: new Date(now.getTime() - daysAgo * DAY) });
      await prismaBase.agentCollection.create({ data: { tenantId, orderId, agentId: p.id, amount: 10, status: 'draft', allocatedAmount: 0, collectionDate: now } });
    }
    const from = new Date(now.getTime() - DAY).toISOString().slice(0, 10);
    const to = new Date(now.getTime() + DAY).toISOString().slice(0, 10);

    const reasons = await request(app).get(`/api/delivery-partners/failure-reasons?from=${from}&to=${to}&partnerId=${p.id}`).set(bearer(admin.token));
    expect(reasons.body).toMatchObject({ total: 2, failed: 1, returned: 1 });
    expect(reasons.body.reasons.find((r: any) => r.reason === 'refused').count).toBe(1);
    expect(reasons.body.reasons.find((r: any) => r.reason === 'not_reachable').count).toBe(1);

    const list = await request(app).get(`/api/delivery-partners?from=${from}&to=${to}`).set(bearer(admin.token));
    const row = list.body.rows.find((r: any) => r.partnerId === p.id);
    expect(row.failedOrReturned).toBe(reasons.body.total); // the card and the table agree
    expect(row.cashHeld).toBe('420.00');
    expect(row.oldestUnpaidDays).toBe(6);
    const idle = list.body.rows.find((r: any) => r.partnerId === P.ok);
    expect([idle.cashHeld, idle.oldestUnpaidDays]).toEqual([null, null]);
  });

  it('a click from a reasons-card row (failure + dates + dateBasis=closed) lands on an Orders list with the same count; the default basis is unchanged', async () => {
    const p = await mkPartner('clicker');
    const DAY = 86_400_000;
    const now = new Date();
    const old = new Date(now.getTime() - 40 * DAY);
    await mkOrder('failed_delivery', p.id, { createdAt: old, failureReason: 'wrong_address' }); // placed long ago, failed today
    await mkOrder('returned', p.id, { createdAt: old, failureReason: 'wrong_address', returnedAt: now });
    const early = await mkOrder('failed_delivery', p.id, { createdAt: now, failureReason: 'wrong_address' }); // placed today, failed long ago
    await prismaBase.order.update({ where: { id: early }, data: { updatedAt: old } });
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const from = day(new Date(now.getTime() - DAY));
    const to = day(new Date(now.getTime() + DAY));

    const card = await request(app).get(`/api/delivery-partners/failure-reasons?from=${from}&to=${to}`).set(bearer(admin.token));
    const cardCount = card.body.reasons.find((r: any) => r.reason === 'wrong_address').count;
    expect(cardCount).toBeGreaterThanOrEqual(2);
    const closed = await request(app).get(`/api/orders?failureReason=wrong_address&startDate=${from}&endDate=${to}&dateBasis=closed&limit=100`).set(bearer(admin.token));
    expect(closed.status).toBe(200);
    expect(closed.body.pagination.total).toBe(cardCount);
    // the order basis (default) still filters on the placed date: it finds the order placed today, not the two placed long ago
    const placed = await request(app).get(`/api/orders?failureReason=wrong_address&startDate=${from}&endDate=${to}&limit=100`).set(bearer(admin.token));
    expect(placed.body.pagination.total).not.toBe(cardCount);
    const ids = placed.body.orders.map((o: any) => o.id);
    expect(ids).toContain(early);
  });

  it('failure reasons of the partner: failed 2 and returned 1 are counted by reason, an order with no reason is "other"', async () => {
    const mix = P.mix;
    await mkOrder('failed_delivery', mix);
    const res = await request(app).get(`/api/delivery-partners/failure-reasons?${WIDE}&partnerId=${mix}`).set(bearer(admin.token));
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.reasons.map((r: any) => [r.reason, r.count]));
    expect(by).toMatchObject({ not_reachable: 1, refused: 2, other: 1 });
    expect(res.body.total).toBe(4);
  });
});

describe('region normalisation (O3)', () => {
  it('every region of Ghana maps from "<name> Region", lower case and spaced, to its own name', async () => {
    const regions = getRegionsForCountry('GH');
    expect(regions.length).toBeGreaterThan(10);
    for (const r of regions) {
      for (const typed of [`${r} Region`, r.toLowerCase(), `  ${r}  `]) {
        expect([typed, await runInTenant(tenantId, () => normalizeOrderRegion(typed))]).toEqual([typed, r]);
      }
    }
  });

  it('a store in Nigeria uses the regions of Nigeria: "lagos" maps, a Ghana region is kept as typed', async () => {
    expect(getRegionsForCountry('NG')).toContain('Lagos');
    expect(await runInTenant(ngTenantId, () => normalizeOrderRegion('lagos'))).toBe('Lagos');
    expect(await runInTenant(ngTenantId, () => normalizeOrderRegion('Lagos State'))).toBe('Lagos');
    expect(await runInTenant(ngTenantId, () => normalizeOrderRegion('Lagos Island State'))).toBe('Lagos Island State'); // no known region left: kept as typed
    expect(await runInTenant(tenantId, () => normalizeOrderRegion('Ashanti State'))).toBe('Ashanti'); // the same strip on a Ghana store
    expect(await runInTenant(ngTenantId, () => normalizeOrderRegion('Greater Accra Region'))).toBe('Greater Accra Region');
    expect(await runInTenant(tenantId, () => normalizeOrderRegion('lagos'))).toBe('lagos');
  });

  it('the review list leaves out a clean region, a digital order and a deleted order', async () => {
    await mkOrder('confirmed', null, { deliveryState: 'Ashanti' });
    await mkOrder('payment_pending', null, { deliveryState: 'Digital Only Place' });
    await mkOrder('digital_delivered', null, { deliveryState: 'Digital Only Place' });
    await mkOrder('confirmed', null, { deliveryState: 'Deleted Place', deletedAt: new Date() });
    await mkOrder('confirmed', null, { deliveryState: 'Kumasi Central' });
    await mkOrder('confirmed', null, { deliveryState: 'Kumasi Central' });
    const res = await request(app).get('/api/delivery-partners/region-review').set(bearer(admin.token));
    expect(res.status).toBe(200);
    const values = res.body.regions.map((r: any) => r.value);
    expect(values).not.toContain('Ashanti');
    expect(values).not.toContain('Digital Only Place');
    expect(values).not.toContain('Deleted Place');
    expect(res.body.regions.find((r: any) => r.value === 'Kumasi Central')).toMatchObject({ orders: 2, suggestion: null });
  });

  it('the review list of the Nigerian store holds its own orders only', async () => {
    await mkOrder('confirmed', null, { deliveryState: 'Lagos' }, ngTenantId, ngCustomerId);
    await mkOrder('confirmed', null, { deliveryState: 'Greater Accra' }, ngTenantId, ngCustomerId);
    const ngAdmin = await mkUser(ngTenantId, 'admin', 'admin');
    const res = await request(app).get('/api/delivery-partners/region-review').set(bearer(ngAdmin.token));
    expect(res.status).toBe(200);
    expect(res.body.regions.map((r: any) => r.value)).toEqual(['Greater Accra']);
  });
});

describe('delivery proof access with no token or a super admin', () => {
  it('no token is 401 on the proof routes', async () => {
    const orderId = await mkOrder('confirmed', P.ok);
    expect((await request(app).get(`/api/deliveries/by-order/${orderId}`)).status).toBe(401);
    expect((await request(app).get(`/api/delivery-partners/${P.ok}/order-proofs?orderIds=${orderId}`)).status).toBe(401);
  });

  it('an owner reads the proof block and the batched proofs of a partner', async () => {
    const owner = await mkUser(tenantId, 'owner', 'super_admin');
    const orderId = await mkOrder('confirmed', P.ok);
    expect((await request(app).get(`/api/deliveries/by-order/${orderId}`).set(bearer(owner.token))).status).toBe(200);
    const batch = await request(app).get(`/api/delivery-partners/${P.ok}/order-proofs?orderIds=${orderId}`).set(bearer(owner.token));
    expect(batch.status).toBe(200);
    expect(batch.body.proofs).toEqual([{ orderId, photoUrl: null, attemptCount: 0 }]);
  });
});
