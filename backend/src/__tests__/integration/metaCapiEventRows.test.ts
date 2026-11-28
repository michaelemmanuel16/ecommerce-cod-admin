/**
 * M8b-T06 (COD-201): the Meta CAPI outbox rows written by the order state machine, against the test DB.
 * Rows only for new orders (attributionQuality set), in the move's own transaction, one per order and event.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import { prismaBase } from '../../utils/prisma';
import prisma from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { transitionOrder, TransitionActor } from '../../services/orderStateMachine';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';

const SUFFIX = Date.now();
const ADMIN: TransitionActor = { kind: 'user', userId: undefined, role: 'admin' };
const INTEGRATION: TransitionActor = { kind: 'integration' };
let tenantId: string;
let customerId: number;
let agentId: number;

const mk = async (status: any, extra: Record<string, unknown> = {}) =>
  (await prismaBase.order.create({
    data: { customerId, status, subtotal: 10, totalAmount: 10, tenantId, attributionQuality: 'phone_only', deliveryAgentId: agentId, ...extra } as any,
  })).id;
const rows = (orderId: number) => prismaBase.metaCapiEvent.findMany({ where: { orderId }, orderBy: { id: 'asc' } });
const inTenant = <T>(fn: () => Promise<T>) => runInTenant(tenantId, fn);

beforeAll(async () => {
  tenantId = (await createTenant('CAPI Rows Tenant')).id;
  customerId = (await prismaBase.customer.create({
    data: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: `+2332${String(SUFFIX).slice(-8)}`, address: '3 Test Rd', state: 'Greater Accra', area: 'Accra', tenantId },
  })).id;
  agentId = (await prismaBase.user.create({
    data: { email: `capi-agent-${SUFFIX}@codadmin.test`, password: 'x', firstName: 'Kofi', lastName: 'Agent', role: 'delivery_agent', tenantId },
  })).id;
  ADMIN.userId = (await prismaBase.user.create({
    data: { email: `capi-admin-${SUFFIX}@codadmin.test`, password: 'x', firstName: 'Ada', lastName: 'Admin', role: 'admin', tenantId },
  })).id;
}, 30000);

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('CAPI event rows from the state machine (real DB)', () => {
  it('moving to confirmed writes one pending OrderConfirmed row stamped now, with the order tenant', async () => {
    const id = await mk('pending_confirmation');
    const before = Date.now();
    await inTenant(() => transitionOrder(id, 'confirmed', ADMIN));
    const [row, ...rest] = await rows(id);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({ orderId: id, eventName: 'OrderConfirmed', eventId: `order-${id}-OrderConfirmed`, status: 'pending', attempts: 0, tenantId });
    expect(row.eventTime.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.eventTime.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('the row is written in the move transaction: a move that rolls back leaves no row', async () => {
    const id = await mk('pending_confirmation');
    await inTenant(() =>
      prisma.$transaction(async (tx) => {
        await transitionOrder(id, 'confirmed', ADMIN, { tx });
        expect(await tx.metaCapiEvent.count({ where: { orderId: id } })).toBe(1);
        throw new Error('rollback');
      }).catch(() => undefined),
    );
    expect(await rows(id)).toHaveLength(0);
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id } })).status).toBe('pending_confirmation');
  });

  it('moving to delivered writes one OrderDelivered row; confirmed -> delivered by an agent writes both rows over time', async () => {
    const id = await mk('pending_confirmation');
    await inTenant(() => transitionOrder(id, 'confirmed', ADMIN));
    await inTenant(() => transitionOrder(id, 'out_for_delivery', ADMIN));
    await inTenant(() => transitionOrder(id, 'delivered', ADMIN));
    const all = await rows(id);
    expect(all.map((r) => r.eventName)).toEqual(['OrderConfirmed', 'OrderDelivered']);
    expect(all[1].eventId).toBe(`order-${id}-OrderDelivered`);
  });

  it('delivered -> returned -> delivered raises no error and keeps one OrderDelivered row', async () => {
    const id = await mk('out_for_delivery');
    await inTenant(() => transitionOrder(id, 'delivered', ADMIN));
    await inTenant(() => transitionOrder(id, 'returned', ADMIN));
    await inTenant(() => transitionOrder(id, 'delivered', INTEGRATION));
    const delivered = (await rows(id)).filter((r) => r.eventName === 'OrderDelivered');
    expect(delivered).toHaveLength(1);
  });

  it('a delivery date of today is stamped now', async () => {
    const id = await mk('out_for_delivery');
    const before = Date.now();
    await inTenant(() => transitionOrder(id, 'delivered', ADMIN, { deliveryDate: new Date() }));
    const [row] = await rows(id);
    expect(row.eventTime.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('an old import with an old delivery date gets a row stamped with the old date (the sender skips it as too old)', async () => {
    const old = new Date('2026-01-10T00:00:00Z');
    const id = await mk('pending_confirmation', { createdAt: old });
    await inTenant(() => transitionOrder(id, 'delivered', INTEGRATION, { deliveryDate: old, imported: true }));
    const [row] = await rows(id);
    expect(row.eventName).toBe('OrderDelivered');
    expect(row.eventTime).toEqual(old);
  });

  it('delivered is never stamped before the order was last confirmed or created', async () => {
    const createdAt = new Date('2026-02-01T00:00:00Z');
    const confirmedAt = new Date('2026-02-03T10:00:00Z');
    const id = await mk('confirmed', { createdAt });
    await prismaBase.orderHistory.create({ data: { tenantId, orderId: id, status: 'confirmed', createdAt: confirmedAt } });
    // a delivery date before the confirmation (a sloppy import date) is lifted to the confirmation time
    await inTenant(() => transitionOrder(id, 'delivered', INTEGRATION, { deliveryDate: new Date('2026-02-02T00:00:00Z') }));
    const [row] = await rows(id);
    expect(row.eventTime).toEqual(confirmedAt);
  });

  it('digital_delivered writes nothing', async () => {
    const id = await mk('payment_pending', { orderType: 'digital' });
    await inTenant(() => transitionOrder(id, 'digital_delivered', { kind: 'system' }, { deliveryDate: new Date() }));
    expect(await rows(id)).toHaveLength(0);
  });

  it('an order with no attributionQuality (created before M8b) writes nothing for confirmed or delivered', async () => {
    const id = await mk('pending_confirmation', { attributionQuality: null });
    await inTenant(() => transitionOrder(id, 'confirmed', ADMIN));
    await inTenant(() => transitionOrder(id, 'out_for_delivery', ADMIN));
    await inTenant(() => transitionOrder(id, 'delivered', ADMIN));
    expect(await rows(id)).toHaveLength(0);
  });
});
