/**
 * Ledger gap detail: the note the check writes and the order-level detail endpoint (GET /api/findings/:id/detail).
 * One small tenant: an order whose delivery date moved after its revenue was booked (+200 on the new day, -200 on the
 * old day), a delivered order with no revenue entry (+160), and an order that agrees on both sides.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import request from 'supertest';
import app from '../../server';
import prisma, { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { GLAutomationService, ORDER_GL_INCLUDE } from '../../services/glAutomationService';
import { checkLedgerForTenant } from '../../services/ledgerCheckService';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { mkCustomer, mkOrder, type SettlementWorld } from './helpers/settlementFixtures';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(180_000);

const NOW = new Date('2026-12-10T10:00:00Z');

let tenantId: string;
let otherTenantId: string;
let owner: { id: number; token: string };
let otherOwner: { id: number; token: string };
let world: SettlementWorld;
const ids: Record<string, number> = {};

/** Post the revenue entry of a delivered order, as the delivery path does. */
async function postRevenue(orderId: number) {
  await runInTenant(tenantId, async () => {
    const order = await prisma.order.findFirstOrThrow({ where: { id: orderId }, include: ORDER_GL_INCLUDE });
    await prisma.$transaction(async (tx) => {
      await GLAutomationService.createRevenueRecognitionEntry(tx as any, order as any, GLAutomationService.calculateTotalCOGS(order.orderItems), owner.id);
    });
  });
}

const gapFinding = (day: string) => prismaBase.finding.findFirstOrThrow({ where: { tenantId, type: 'ledger_gap', subjectId: day } });
const detail = (token: string, id: number) => request(app).get(`/api/findings/${id}/detail`).set(bearer(token));

beforeAll(async () => {
  tenantId = (await createTenant('GapDetail')).id;
  otherTenantId = (await createTenant('GapDetail Other')).id;
  await seedTenantDefaults(tenantId);
  await seedTenantDefaults(otherTenantId);
  owner = await mkUser(tenantId, 'gowner', 'super_admin');
  otherOwner = await mkUser(otherTenantId, 'gother', 'super_admin');
  world = { tenantId, customerId: await mkCustomer(tenantId, '0240000777'), actorId: owner.id };

  // Moved: delivered on 8 Dec and booked then, but its delivery date is now 9 Dec
  ids.moved = await mkOrder(world, null, 'delivered', { total: 200, deliveryDate: new Date('2026-12-08T10:00:00Z') });
  await postRevenue(ids.moved);
  await prismaBase.order.update({ where: { id: ids.moved }, data: { deliveryDate: new Date('2026-12-09T10:00:00Z') } });
  // Not booked: delivered on 7 Dec with no revenue entry
  ids.unbooked = await mkOrder(world, null, 'delivered', { total: 160, deliveryDate: new Date('2026-12-07T10:00:00Z') });
  // Agrees on both sides (same day as the moved order's old day)
  ids.fine = await mkOrder(world, null, 'delivered', { total: 300, deliveryDate: new Date('2026-12-08T11:00:00Z') });
  await postRevenue(ids.fine);

  await checkLedgerForTenant(tenantId, NOW);
});

afterAll(async () => {
  await prismaBase.finding.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
  await prismaBase.auditLog.deleteMany({ where: { tenantId } });
  await deleteTenantRows([tenantId, otherTenantId]);
  await prismaBase.$disconnect();
});

describe('ledger check note', () => {
  it('opens +200 on the new day, -200 on the old day, +160 on the unbooked day, each with a plain note', async () => {
    const [d9, d8, d7] = await Promise.all([gapFinding('2026-12-09'), gapFinding('2026-12-08'), gapFinding('2026-12-07')]);
    expect(d9.amount?.toString()).toBe('200');
    expect(d8.amount?.toString()).toBe('-200');
    expect(d7.amount?.toString()).toBe('160');
    expect(d9.note).toMatch(/^9 Dec: orders .*200.*, books .*0.*\.$/);
    expect(d8.note).toMatch(/^8 Dec: orders .*300.*, books .*500.*\.$/);
    expect(d7.note).toMatch(/^7 Dec: orders .*160.*, books .*0.*\.$/);
    ids.d9 = d9.id; ids.d8 = d8.id; ids.d7 = d7.id;
  });

  it('a later run keeps one Finding per day and fills the note of an old one', async () => {
    await prismaBase.finding.update({ where: { id: ids.d9 }, data: { note: null } });
    await checkLedgerForTenant(tenantId, NOW);
    expect(await prismaBase.finding.count({ where: { tenantId, type: 'ledger_gap' } })).toBe(3);
    expect((await gapFinding('2026-12-09')).note).toMatch(/^9 Dec: /);
  });
});

describe('GET /api/findings/:id/detail', () => {
  it('names the moved order on the new day: date_moved, booked on 8 Dec', async () => {
    const res = await detail(owner.token, ids.d9);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ day: '2026-12-09', orderRevenue: '200.00', ledgerRevenue: '0.00', gap: '200.00' });
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0]).toMatchObject({
      orderId: ids.moved, orderRef: `#${ids.moved}`, status: 'delivered', orderAmount: '200.00', ledgerAmount: '0.00', difference: '200.00',
      deliveryDate: '2026-12-09', ledgerEntryDates: ['2026-12-08'],
      reason: { code: 'date_moved', text: 'Delivery date is 9 Dec, but its revenue was booked on 8 Dec.' },
    });
  });

  it('names the moved order on the old day: date_moved, delivery date now 9 Dec', async () => {
    const res = await detail(owner.token, ids.d8);
    expect(res.body).toMatchObject({ day: '2026-12-08', orderRevenue: '300.00', ledgerRevenue: '500.00', gap: '-200.00' });
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0]).toMatchObject({
      orderId: ids.moved, orderAmount: '0.00', ledgerAmount: '200.00', difference: '-200.00',
      reason: { code: 'date_moved', text: 'Revenue was booked on 8 Dec, but the delivery date is now 9 Dec.' },
    });
  });

  it('names a delivered order with no revenue entry: not_booked', async () => {
    const res = await detail(owner.token, ids.d7);
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0]).toMatchObject({
      orderId: ids.unbooked, difference: '160.00', ledgerEntryDates: [],
      reason: { code: 'not_booked', text: 'Delivered on 7 Dec, but no revenue entry exists.' },
    });
  });

  it('refuses another tenant (404) and a Finding of another type (400)', async () => {
    expect((await detail(otherOwner.token, ids.d9)).status).toBe(404);
    const other = await prismaBase.finding.create({ data: { tenantId, type: 'cash_gap', subjectType: 'test', subjectId: 'x', amount: 5 } });
    expect((await detail(owner.token, other.id)).status).toBe(400);
  });
});
