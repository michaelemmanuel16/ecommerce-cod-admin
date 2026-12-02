/**
 * Pre-launch D4: orders on the delivery basis (failed and returned orders count, with their own date), customers
 * imported with legacy data (edit, stats, town filter) and the order timeline for a delivery agent.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';
import { cleanTown } from '../../services/customerService';
import orderService from '../../services/orderService';
import { ensureSystemUser } from '../../services/systemUserService';
import { tenantStorage } from '../../utils/tenantContext';

jest.setTimeout(120_000);

const tail = String(Date.now()).slice(-6);
let tenantId: string;
let owner: string;
let agent: { id: number; token: string };
const ids = {} as Record<string, number>;

const day = (iso: string) => new Date(`${iso}T10:00:00Z`);

const customerData = (firstName: string, n: number, extra: Record<string, unknown> = {}) => ({
  firstName, lastName: 'T', phoneNumber: `+233245${tail}${n}`, address: '1 St', state: 'Greater Accra', area: 'Accra', tenantId, ...extra,
});

const order = (customerId: number, extra: Record<string, unknown> = {}) =>
  prismaBase.order.create({
    data: {
      customerId, status: 'pending_confirmation', subtotal: 10, totalAmount: 10, codAmount: 10, tenantId,
      deliveryAddress: '1 St', deliveryState: 'Greater Accra', deliveryArea: 'Accra', ...extra,
    } as any,
  });

beforeAll(async () => {
  tenantId = (await createTenant('D4 Orders Customers')).id;
  owner = (await mkUser(tenantId, 'd4-owner', 'super_admin')).token;
  agent = await mkUser(tenantId, 'd4-agent', 'delivery_agent');

  const buyer = await prismaBase.customer.create({ data: customerData('Buyer', 1) as any });
  ids.buyer = buyer.id;
  // placed in September, closed in October
  ids.delivered = (await order(buyer.id, { status: 'delivered', createdAt: day('2026-09-20'), deliveryDate: day('2026-10-10') })).id;
  ids.returned = (await order(buyer.id, { status: 'returned', createdAt: day('2026-09-21'), returnedAt: day('2026-10-12') })).id;
  const failed = await order(buyer.id, {
    status: 'failed_delivery', createdAt: day('2026-09-22'),
    orderHistory: { create: { tenantId, status: 'failed_delivery', fromStatus: 'out_for_delivery', createdAt: day('2026-10-14') } },
  });
  ids.failed = failed.id;
  ids.open = (await order(buyer.id, { status: 'pending_confirmation', createdAt: day('2026-10-15') })).id;
}, 60_000);

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('orders on the delivery date basis', () => {
  const list = (query: Record<string, unknown>) =>
    request(app).get('/api/orders').query({ limit: 100, ...query }).set(bearer(owner));

  it('lists delivered, returned and failed orders closed in the range, each with its closing date', async () => {
    const res = await list({ dateBasis: 'delivery', startDate: '2026-10-01', endDate: '2026-10-31' });
    expect(res.status).toBe(200);
    const byId = new Map<number, any>(res.body.orders.map((o: any) => [o.id, o]));
    expect([...byId.keys()].sort()).toEqual([ids.delivered, ids.returned, ids.failed].sort());
    expect(byId.get(ids.delivered).closedAt).toBe(day('2026-10-10').toISOString());
    expect(byId.get(ids.returned).closedAt).toBe(day('2026-10-12').toISOString());
    expect(byId.get(ids.failed).closedAt).toBe(day('2026-10-14').toISOString());
  });

  it('counts the same three outcomes, and leaves September out', async () => {
    const res = await request(app).get('/api/orders/counts').query({ dateBasis: 'delivery', startDate: '2026-10-01', endDate: '2026-10-31' }).set(bearer(owner));
    expect(res.body.byStatus).toMatchObject({ delivered: 1, returned: 1, failed_delivery: 1, pending_confirmation: 0 });
    expect(res.body.all).toBe(3);
    const sep = await list({ dateBasis: 'delivery', startDate: '2026-09-01', endDate: '2026-09-30' });
    expect(sep.body.orders).toHaveLength(0);
  });

  it('the order date basis still uses the placing date and sends no closing date', async () => {
    const res = await list({ startDate: '2026-10-01', endDate: '2026-10-31' });
    expect(res.body.orders.map((o: any) => o.id)).toEqual([ids.open]);
    expect(res.body.orders[0]).not.toHaveProperty('closedAt');
  });
});

const prisma_customer = (id: number) => prismaBase.customer.findUniqueOrThrow({ where: { id } });

describe('customers imported with legacy data', () => {
  const edit = (id: number, body: Record<string, unknown>) =>
    request(app).put(`/api/customers/${id}`).send(body).set(bearer(owner));
  const read = (id: number) => request(app).get(`/api/customers/${id}`).set(bearer(owner));

  beforeAll(async () => {
    // what the Logiswift import left: a phone of 8 digits and no town
    ids.legacy = (await prismaBase.customer.create({
      data: customerData('Legacy', 2, { phoneNumber: `+0001${tail}`, area: '' }) as any,
    })).id;
  });

  it('saves a note while the old phone and empty town stay as they are, and reads it back', async () => {
    const res = await edit(ids.legacy, { phoneNumber: `+0001${tail}`, notes: 'called back' });
    expect(res.status).toBe(200);
    const body = (await read(ids.legacy)).body;
    const back = body.customer ?? body;
    expect(back.notes).toBe('called back');
    expect(back.phoneNumber).toBe(`+0001${tail}`);
    expect(back.area).toBe('');
  });

  it('still refuses a phone that was changed to a short one', async () => {
    const res = await edit(ids.legacy, { phoneNumber: '12345' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('at least 9 digits');
  });

  it('refuses a blank or null phone and keeps the stored one', async () => {
    for (const phoneNumber of ['', null]) {
      const res = await edit(ids.legacy, { phoneNumber, notes: 'x' });
      expect(res.status).toBe(400);
    }
    expect((await prisma_customer(ids.legacy)).phoneNumber).toBe(`+0001${tail}`);
  });

  it('refuses a blank phone even when the stored phone is blank too, and leaves the row as it was', async () => {
    const blank = await prismaBase.customer.create({ data: customerData('Blank', 3, { phoneNumber: '', area: 'Accra' }) as any });
    try {
      for (const phoneNumber of ['', '  ', null]) {
        const res = await edit(blank.id, { phoneNumber, notes: 'x' });
        expect(res.status).toBe(400);
      }
      const row = await prisma_customer(blank.id);
      expect(row.phoneNumber).toBe('');
      expect(row.notes ?? null).toBe(blank.notes ?? null);
    } finally {
      await prismaBase.customer.delete({ where: { id: blank.id } });
    }
  });

  it('refuses the phone 123', async () => {
    expect((await edit(ids.legacy, { phoneNumber: '123' })).status).toBe(400);
    expect((await prisma_customer(ids.legacy)).phoneNumber).toBe(`+0001${tail}`);
  });

  it('an unchanged legacy phone with a new city saves, and the city reads back', async () => {
    const res = await edit(ids.legacy, { phoneNumber: `+0001${tail}`, area: 'Tema' });
    expect(res.status).toBe(200);
    const back = (await read(ids.legacy)).body;
    expect((back.customer ?? back).area).toBe('Tema');
  });

  it('checks the types of what was sent', async () => {
    expect((await edit(ids.legacy, { notes: 12 })).status).toBe(400);
    expect((await edit(ids.legacy, { email: 'not-an-email' })).status).toBe(400);
  });

  it('takes a changed phone and normalises it', async () => {
    const res = await edit(ids.legacy, { phoneNumber: `0245${tail}` });
    expect(res.status).toBe(200);
    const back = await prisma_customer(ids.legacy);
    expect(back.phoneNumber).toBe(`+233245${tail}`);
  });
});

describe('town filter', () => {
  it('cleanTown trims the region suffix and the country, and collapses spacing', () => {
    expect(cleanTown('Western North|4963')).toBe('Western North');
    expect(cleanTown('Accra, Ghana')).toBe('Accra');
    expect(cleanTown('  Kasoa   Market ')).toBe('Kasoa Market');
  });

  it('lists one clean name per town and filters on every stored spelling, without changing stored data', async () => {
    const stored = ['Accra, Ghana', 'accra', 'Accra', 'Western North|4963', 'Western North'];
    for (const [n, area] of stored.entries()) {
      await prismaBase.customer.create({ data: customerData(`Town${n}`, `5${n}`, { area }) as any });
    }
    const towns = await request(app).get('/api/customers/towns').set(bearer(owner));
    expect(towns.status).toBe(200);
    const names: string[] = towns.body.towns ?? towns.body;
    expect(names.filter((t) => t.toLowerCase() === 'accra')).toHaveLength(1);
    expect(names.filter((t) => t.toLowerCase() === 'western north')).toHaveLength(1);
    expect(names.some((t) => t.includes('|') || t.includes(','))).toBe(false);

    const filtered = await request(app).get('/api/customers').query({ area: 'Western North', limit: 100 }).set(bearer(owner));
    expect(filtered.body.customers.map((c: any) => c.area).sort()).toEqual(['Western North', 'Western North|4963']);
    const accra = await request(app).get('/api/customers').query({ area: 'Accra', limit: 100, search: 'Town' }).set(bearer(owner));
    expect(accra.body.customers).toHaveLength(3);
  });
});

describe('order timeline by role', () => {
  it('the Logiswift line written by the integration status move is hidden from an agent and a rep, shown to the owner', async () => {
    await ensureSystemUser(tenantId);
    const rep = await mkUser(tenantId, 'd4-rep', 'sales_rep');
    const o = await order(ids.buyer, { status: 'confirmed', deliveryAgentId: agent.id, customerRepId: rep.id });
    // the shape the orders_update_status tool writes: an integration actor, a status move and a "Logiswift <ref> · shipped <date>" note
    await tenantStorage.run({ tenantId }, () =>
      orderService.updateOrderStatus(o.id, { status: 'out_for_delivery', notes: 'Logiswift XPV7ITMPU · shipped 2026-10-15', actor: { kind: 'integration' } }),
    );
    const text = async (token: string) => JSON.stringify((await request(app).get(`/api/orders/${o.id}/timeline`).set(bearer(token))).body);
    expect(await text(owner)).toContain('Logiswift XPV7ITMPU');
    for (const token of [agent.token, rep.token]) {
      const seen = await text(token);
      expect(seen).not.toContain('Logiswift');
      expect(seen).toContain('Out for delivery');
    }
  });
});
