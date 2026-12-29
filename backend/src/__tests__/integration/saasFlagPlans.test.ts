/**
 * M3-T26 (COD-24): SaaS signup flag, platform plans, billing data from the plans table.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { generateAccessToken } from '../../utils/jwt';
import { stockUp } from './helpers/stock';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';
import { bearer, superAdminToken } from './helpers/superAdminToken';

jest.setTimeout(120_000);

const SUFFIX = Date.now();
let tenantA: Awaited<ReturnType<typeof createTenant>>;
let tenantB: Awaited<ReturnType<typeof createTenant>>;
let tokenA: string;
let tokenB: string;
let platformToken: string;

const body = () => ({ companyName: `Flag Co ${SUFFIX}`, adminEmail: `flag-${SUFFIX}@codadmin.test`, adminPassword: 'Passw0rd!test', adminName: 'Flag Admin' });

beforeAll(async () => {
  tenantA = await createTenant('Flag A');
  tenantB = await createTenant('Flag B');
  tokenA = await superAdminToken(tenantA.id, tenantA.slug, 'flag-owner');
  tokenB = await superAdminToken(tenantB.id, tenantB.slug, 'flag-owner');
  const admin = await prismaBase.user.create({
    data: { email: `flag-platform-${SUFFIX}@codadmin.test`, password: 'x', firstName: 'Plat', lastName: 'Form', role: 'super_admin', isPlatformAdmin: true, tenantId: null },
  });
  platformToken = generateAccessToken({ id: admin.id, email: admin.email, role: 'super_admin', tenantId: null, isPlatformAdmin: true } as any);
}, 120_000);

afterAll(async () => {
  delete process.env.SAAS_SIGNUP_ENABLED;
  await prismaBase.user.deleteMany({ where: { email: { startsWith: 'flag-' } } });
  await deleteTenantRows([tenantA.id, tenantB.id]);
  await prismaBase.$disconnect();
});

describe('SAAS_SIGNUP_ENABLED', () => {
  it('flag unset: register-tenant and the subscription callback return 404', async () => {
    delete process.env.SAAS_SIGNUP_ENABLED;
    expect((await request(app).post('/api/auth/register-tenant').send(body())).status).toBe(404);
    expect((await request(app).get('/api/billing/verify-subscription/ref_1').set(bearer(tokenA))).status).toBe(404);
    expect(await prismaBase.user.findUnique({ where: { email: body().adminEmail } })).toBeNull();
  });

  it('flag false: still 404', async () => {
    process.env.SAAS_SIGNUP_ENABLED = 'false';
    expect((await request(app).post('/api/auth/register-tenant').send(body())).status).toBe(404);
  });

  it('flag on: register-tenant works (201) and the callback reaches its handler', async () => {
    process.env.SAAS_SIGNUP_ENABLED = 'true';
    const res = await request(app).post('/api/auth/register-tenant').send(body());
    expect(res.status).toBe(201);
    await deleteTenantRows([res.body.tenant.id]);
    expect((await request(app).get('/api/billing/verify-subscription/ref_1').set(bearer(tokenA))).status).not.toBe(404);
  });
});

describe('trial signup', () => {
  it('a new seller lands on a 7-day trial of the chosen plan, with no Paystack codes, and can create an order after it ends', async () => {
    process.env.SAAS_SIGNUP_ENABLED = 'true';
    const start = Date.now();
    const res = await request(app).post('/api/auth/register-tenant').send({ ...body(), adminEmail: `flag-trial-${SUFFIX}@codadmin.test`, planName: 'starter' });
    expect(res.status).toBe(201);
    const id = res.body.tenant.id;
    const auth = bearer(res.body.tokens.accessToken);
    try {
      const tenant = await prismaBase.tenant.findUniqueOrThrow({ where: { id }, include: { currentPlan: true } });
      expect(tenant).toMatchObject({ subscriptionStatus: 'trialing', paystackCustomerCode: null, paystackSubscriptionCode: null, paystackAuthorizationCode: null });
      expect(tenant.currentPlan!.name).toBe('starter');
      expect(Math.abs(tenant.trialEndsAt!.getTime() - (start + 7 * 24 * 60 * 60 * 1000))).toBeLessThan(60_000);

      const sub = await request(app).get('/api/billing/subscription').set(auth);
      expect(sub.body).toMatchObject({ subscriptionStatus: 'trialing', trialEndsAt: tenant.trialEndsAt!.toISOString(), pendingPlan: null });

      // The trial ended yesterday: orders still go in
      await prismaBase.tenant.update({ where: { id }, data: { trialEndsAt: new Date(start - 24 * 60 * 60 * 1000) } });
      const product = await prismaBase.product.create({ data: { tenantId: id, sku: `TRIAL-${SUFFIX}`, name: 'Trial product', category: 'Test', price: 50, cogs: 20, stockQuantity: 0 } });
      await stockUp(id, product.id, 10);
      const order = await request(app).post('/api/orders').set(auth).send({
        customerPhone: '+233241234567', customerName: 'Trial Buyer', orderItems: [{ productId: product.id, quantity: 1, unitPrice: 50 }],
        subtotal: 50, totalAmount: 50, deliveryAddress: '7 Trial Rd', deliveryState: 'Greater Accra', deliveryArea: 'Accra',
      });
      expect(order.status).toBe(201);
    } finally {
      await deleteTenantRows([id]);
    }
  });

  it('the month count holds only this store, this month and orders that are not deleted; an order over the limit goes in', async () => {
    process.env.SAAS_SIGNUP_ENABLED = 'true';
    const res = await request(app).post('/api/auth/register-tenant').send({ ...body(), adminEmail: `flag-count-${SUFFIX}@codadmin.test`, planName: 'starter' });
    const id = res.body.tenant.id;
    const auth = bearer(res.body.tokens.accessToken);
    const usage = async () => (await request(app).get('/api/billing/subscription').set(auth)).body.usage;
    try {
      const orders = async (tenantId: string, count: number, extra: object = {}) => {
        const customer = await prismaBase.customer.create({
          data: { tenantId, firstName: 'Count', lastName: 'Buyer', phoneNumber: `+2332${String(Date.now()).slice(-8)}`, address: '1 Count Rd', state: 'Greater Accra', area: 'Accra' },
        });
        await prismaBase.order.createMany({
          data: Array.from({ length: count }, () => ({
            tenantId, customerId: customer.id, subtotal: 50, totalAmount: 50, deliveryAddress: '1 Count Rd', deliveryState: 'Greater Accra', deliveryArea: 'Accra', ...extra,
          })),
        });
      };
      await orders(id, 1500);
      await orders(id, 3, { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) });
      await orders(id, 2, { deletedAt: new Date() });
      await orders(tenantB.id, 4);
      expect(await usage()).toMatchObject({ ordersThisMonth: 1500, maxOrders: 1500 });

      const product = await prismaBase.product.create({ data: { tenantId: id, sku: `COUNT-${SUFFIX}`, name: 'Count product', category: 'Test', price: 50, cogs: 20, stockQuantity: 0 } });
      await stockUp(id, product.id, 10);
      const order = await request(app).post('/api/orders').set(auth).send({
        customerPhone: '+233241234568', customerName: 'Over Limit', orderItems: [{ productId: product.id, quantity: 1, unitPrice: 50 }],
        subtotal: 50, totalAmount: 50, deliveryAddress: '7 Trial Rd', deliveryState: 'Greater Accra', deliveryArea: 'Accra',
      });
      expect(order.status).toBe(201);
      expect((await usage()).ordersThisMonth).toBe(1501);
    } finally {
      await deleteTenantRows([id]);
    }
  });

  it('the first page loads of a new seller may ask for the settings at the same time', async () => {
    process.env.SAAS_SIGNUP_ENABLED = 'true';
    const res = await request(app).post('/api/auth/register-tenant').send({ ...body(), adminEmail: `flag-race-${SUFFIX}@codadmin.test`, planName: 'growth' });
    const id = res.body.tenant.id;
    try {
      const all = await Promise.all(Array.from({ length: 6 }, () => request(app).get('/api/admin/settings').set(bearer(res.body.tokens.accessToken))));
      expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(await prismaBase.systemConfig.count({ where: { tenantId: id } })).toBe(1);
    } finally {
      await deleteTenantRows([id]);
    }
  });

  it('refuses enterprise and the retired pro plan', async () => {
    process.env.SAAS_SIGNUP_ENABLED = 'true';
    for (const planName of ['enterprise', 'pro']) {
      expect((await request(app).post('/api/auth/register-tenant').send({ ...body(), planName })).status).toBe(400);
    }
  });
});

describe('plans', () => {
  it('the plans table holds the approved prices and limits', async () => {
    const res = await request(app).get('/api/billing/plans');
    const rows = res.body.plans.map((p: any) => [p.name, p.priceNGN === null ? null : Number(p.priceNGN), p.maxOrders, p.maxUsers]);
    expect(rows).toEqual([
      ['starter', 15000, 1500, 5],
      ['growth', 30000, 5000, 15],
      ['scale', 65000, 20000, null],
      ['enterprise', null, null, null],
    ]);
  });

  it('GET /api/platform/plans returns the active plans plus free, from the table', async () => {
    const res = await request(app).get('/api/platform/plans').set(bearer(platformToken));
    expect(res.status).toBe(200);
    const names = res.body.plans.map((p: any) => p.name);
    expect(names).toEqual(['free', 'starter', 'growth', 'scale', 'enterprise']);
    const rows = await prismaBase.plan.findMany({ where: { name: { in: names } } });
    const growth = res.body.plans.find((p: any) => p.name === 'growth');
    const growthRow = rows.find((r) => r.name === 'growth')!;
    expect(Number(growth.priceNGN)).toBe(Number(growthRow.priceNGN));
    expect(growth.maxOrders).toBe(growthRow.maxOrders);
    expect(growth.maxUsers).toBe(growthRow.maxUsers);
    expect(names).not.toContain('pro');
  });

  it('GET /api/platform/plans is for platform admins only', async () => {
    expect((await request(app).get('/api/platform/plans').set(bearer(tokenA))).status).toBe(403);
    expect((await request(app).get('/api/platform/plans')).status).toBe(401);
  });

  it('billing reads the plan numbers from the plans table, and the pending plan feeds the banner', async () => {
    const growth = (await prismaBase.plan.findUnique({ where: { name: 'growth' } }))!;
    await prismaBase.tenant.update({ where: { id: tenantA.id }, data: { currentPlanId: growth.id, subscriptionStatus: 'pending' } });
    const res = await request(app).get('/api/billing/subscription').set(bearer(tokenA));
    expect(res.status).toBe(200);
    expect(res.body.plan.maxOrders).toBe(growth.maxOrders);
    expect(Number(res.body.nextChargeAmount)).toBe(Number(growth.priceNGN));
    expect(res.body.usage).toMatchObject({ maxOrders: growth.maxOrders, maxUsers: growth.maxUsers });
    expect(res.body.pendingPlan).toMatchObject({ name: 'growth', displayName: growth.displayName, status: 'pending' });
    expect(Number(res.body.pendingPlan.priceNGN)).toBe(Number(growth.priceNGN));

    // Change the row: the response follows it (no number lives in code).
    await prismaBase.plan.update({ where: { id: growth.id }, data: { maxOrders: 1234 } });
    try {
      const again = await request(app).get('/api/billing/subscription').set(bearer(tokenA));
      expect(again.body.usage.maxOrders).toBe(1234);
    } finally {
      await prismaBase.plan.update({ where: { id: growth.id }, data: { maxOrders: growth.maxOrders } });
    }

    // Two tenants: B has no plan and no banner.
    const other = await request(app).get('/api/billing/subscription').set(bearer(tokenB));
    expect(other.body.pendingPlan).toBeNull();
    expect(other.body.plan).toBeNull();
  });

  it('GET /api/billing/plans lists the active plans', async () => {
    const res = await request(app).get('/api/billing/plans');
    expect(res.body.plans.map((p: any) => p.name).sort()).toEqual(['enterprise', 'growth', 'scale', 'starter']);
  });
});
