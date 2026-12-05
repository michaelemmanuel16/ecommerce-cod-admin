/**
 * collectedAmount on the move to delivered (Logiswift reconciliation): the order is brought to the amount the partner collected
 * BEFORE revenue posts, so revenue, the delivery fee (a percent rule reads the total) and stock all use the right figure.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import '../mocks/logger.mock';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { transitionOrder, TransitionActor } from '../../services/orderStateMachine';
import orderService from '../../services/orderService';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { GL_ACCOUNTS } from '../../config/glAccounts';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';
import { stockUp, levelAt } from './helpers/stock';

jest.mock('../../services/workflowService', () => ({
  __esModule: true,
  default: { triggerStatusChangeWorkflows: () => Promise.resolve() },
}));

const SUFFIX = Date.now();
const INTEGRATION: TransitionActor = { kind: 'integration' };
let tenantId: string;
let customerId: number;
let agentId: number;
let productId: number;

/** An out_for_delivery order of one line: `qty` units at `unit`, COD amount = total unless given. */
const mk = async (qty: number, unit: number, status: any = 'out_for_delivery') => {
  const total = qty * unit;
  const order = await prismaBase.order.create({
    data: { customerId, status, subtotal: total, totalAmount: total, codAmount: total, deliveryAgentId: agentId, tenantId } as any,
  });
  await prismaBase.orderItem.create({ data: { orderId: order.id, productId, quantity: qty, unitPrice: unit, totalPrice: total } });
  return order.id;
};
const inTenant = <T>(fn: () => Promise<T>) => runInTenant(tenantId, fn);
const deliver = (id: number, collectedAmount?: number | string) =>
  inTenant(() => transitionOrder(id, 'delivered', INTEGRATION, { deliveryDate: new Date('2026-12-05T00:00:00Z'), collectedAmount, note: 'Logiswift ABC123' }));
const orderOf = (id: number) => prismaBase.order.findUniqueOrThrow({ where: { id }, include: { orderItems: true } });
const revenueOf = async (id: number) => {
  const entry = await prismaBase.journalEntry.findFirstOrThrow({ where: { tenantId, sourceType: 'order_delivery', sourceId: id } });
  const lines = await prismaBase.accountTransaction.findMany({ where: { journalEntryId: entry.id, account: { code: GL_ACCOUNTS.PRODUCT_REVENUE } } });
  return lines.reduce((sum, l) => sum + Number(l.creditAmount) - Number(l.debitAmount), 0);
};

beforeAll(async () => {
  tenantId = (await createTenant('CA Tenant')).id;
  await seedTenantDefaults(tenantId);
  customerId = (await prismaBase.customer.create({
    data: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: `+2332${String(SUFFIX).slice(-8)}`, address: '3 Test Rd', state: 'Greater Accra', area: 'Accra', tenantId },
  })).id;
  agentId = (await prismaBase.user.create({
    data: { email: `ca-agent-${SUFFIX}@codadmin.test`, password: 'x', firstName: 'Logi', lastName: 'Swift', role: 'delivery_agent', tenantId },
  })).id;
  productId = (await prismaBase.product.create({ data: { tenantId, sku: `CA-${SUFFIX}`, name: 'Test Cream', category: 'test', price: 200, cogs: 25, stockQuantity: 0 } as any })).id;
  await stockUp(tenantId, productId, 50, { name: 'Logiswift', type: 'partner_3pl', userId: agentId });
  // 10 percent of the order total, so the fee shows which total the stamp read
  await prismaBase.feeRule.create({ data: { tenantId, partnerUserId: agentId, outcome: 'delivered', basis: 'percent', amount: 10, validFrom: new Date('2026-01-01') } });
}, 30000);

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('collectedAmount on delivered', () => {
  it('lower: raises the discount, keeps items and stock, posts the collected amount and the fee on it', async () => {
    const id = await mk(2, 200); // app 400
    await deliver(id, 200);

    const order = await orderOf(id);
    expect(order.status).toBe('delivered');
    expect(Number(order.totalAmount)).toBe(200);
    expect(Number(order.codAmount)).toBe(200);
    expect(Number(order.discount)).toBe(200);
    expect(Number(order.subtotal)).toBe(400);
    expect(order.orderItems[0].quantity).toBe(2);
    expect(await revenueOf(id)).toBe(200);
    expect(Number(order.deliveryFee)).toBe(20); // 10 percent of 200, not of 400

    const history = await prismaBase.orderHistory.findFirstOrThrow({ where: { orderId: id, status: 'delivered' } });
    expect(history.notes).toBe('Logiswift ABC123 · Logiswift collected 200.00, app had 400.00');
    expect(history.metadata).toMatchObject({ collectedAmount: { collected: '200.00', previous: '400.00', adjusted: 'discount' } });
  });

  it('higher by one unit: raises the quantity, takes the extra unit out of stock, posts the collected amount', async () => {
    const id = await mk(1, 200); // app 200
    const locationId = (await prismaBase.stockLocation.findFirstOrThrow({ where: { tenantId, name: 'Logiswift' } })).id;
    const before = await levelAt(locationId, productId);
    await deliver(id, '400');

    const order = await orderOf(id);
    expect(order.orderItems[0].quantity).toBe(2);
    expect(Number(order.orderItems[0].totalPrice)).toBe(400);
    expect(Number(order.totalAmount)).toBe(400);
    expect(Number(order.codAmount)).toBe(400);
    expect(Number(order.subtotal)).toBe(400);
    expect(Number(order.deliveryFee)).toBe(40);
    expect(await revenueOf(id)).toBe(400);
    expect(await levelAt(locationId, productId)).toBe(before - 2);
    expect(Number(order.landedCostTotal)).toBe(50);
  });

  it('higher by a part of a unit is refused and the order is left as it was', async () => {
    const id = await mk(1, 200);
    await expect(deliver(id, 350)).rejects.toThrow(/whole number of units/);
    const order = await orderOf(id);
    expect(order.status).toBe('out_for_delivery');
    expect(Number(order.codAmount)).toBe(200);
    expect(order.orderItems[0].quantity).toBe(1);
    expect(await prismaBase.orderHistory.count({ where: { orderId: id, status: 'delivered' } })).toBe(0);
  });

  it('the same amount changes nothing and adds no note', async () => {
    const id = await mk(1, 200);
    await deliver(id, 200);
    const order = await orderOf(id);
    expect(Number(order.discount)).toBe(0);
    const history = await prismaBase.orderHistory.findFirstOrThrow({ where: { orderId: id, status: 'delivered' } });
    expect(history.notes).toBe('Logiswift ABC123');
  });

  it('a cancelled order the portal shows delivered moves with the amount too (integration jump)', async () => {
    const id = await mk(2, 200, 'cancelled');
    await deliver(id, 200);
    const order = await orderOf(id);
    expect(order.status).toBe('delivered');
    expect(Number(order.codAmount)).toBe(200);
    expect(await revenueOf(id)).toBe(200);
  });

  it('is refused with any status but delivered', async () => {
    const id = await mk(1, 200);
    await expect(inTenant(() => transitionOrder(id, 'returned', INTEGRATION, { collectedAmount: 100 }))).rejects.toThrow(/only be sent with a move to delivered/);
    await expect(inTenant(() => orderService.previewStatusUpdate(id, { status: 'returned', actor: INTEGRATION, collectedAmount: 100 }))).rejects.toThrow(/only be sent with a move to delivered/);
  });

  it('the preview shows the collected amount as the revenue and refuses what the move would refuse', async () => {
    const id = await mk(2, 200);
    const preview = await inTenant(() => orderService.previewStatusUpdate(id, { status: 'delivered', actor: INTEGRATION, collectedAmount: 200 }));
    expect(preview.accounting).toMatchObject({ revenue: 'post', amount: '200.00' });
    expect(preview.collected).toMatchObject({ previous: '400.00', collected: '200.00', change: 'discount +200.00' });
    await expect(inTenant(() => orderService.previewStatusUpdate(id, { status: 'delivered', actor: INTEGRATION, collectedAmount: 450 }))).rejects.toThrow(/whole number of units/);
    expect(Number((await orderOf(id)).codAmount)).toBe(400); // a preview writes nothing
  });
});
