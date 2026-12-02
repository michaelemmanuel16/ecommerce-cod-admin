import { describe, it, expect, beforeEach, jest } from '@jest/globals';

jest.mock('../../server', () => ({ io: { emit: jest.fn(), to: jest.fn() } }));
jest.mock('../../queues/workflowQueue', () => ({ workflowQueue: { add: jest.fn().mockResolvedValue({}) } }));
jest.mock('../../services/stockService', () => ({ getAvailableMany: async (ids: number[]) => new Map(ids.map((id) => [id, 1000])), RESERVING: [] }));
jest.mock('../../utils/appEvents', () => ({
  __esModule: true,
  default: { emit: jest.fn() },
  emitOrderCreatedEvent: jest.fn(),
  emitOrderDeletedEvent: jest.fn(),
  AppEvent: { BULK_ORDERS_IMPORTED: 'BULK_ORDERS_IMPORTED', ORDER_CREATED: 'order.created' },
}));
const mockNotify = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../../services/inbox/inboxService', () => ({ notify: (...a: any[]) => mockNotify(...a), findTenantAdmins: jest.fn() }));
jest.mock('../../utils/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { prismaMock } from '../mocks/prisma.mock';
import { useTestTenant } from '../mocks/tenant.mock';
import orderService from '../../services/orderService';
import { notifyOwnerNewOrder } from '../../services/notificationService';
import { getEventDef } from '../../services/inbox/inboxEvents';

const customer = { id: 1, firstName: 'John', lastName: 'Doe', phoneNumber: '+233501234567', totalOrders: 0, totalSpent: 0, tags: [] };
const product = { id: 1, name: 'Test Product', sku: 'T-1', price: 100, stockQuantity: 50 };

describe('owner inbox: new order', () => {
  useTestTenant();
  beforeEach(() => { jest.clearAllMocks(); mockNotify.mockResolvedValue([]); });

  it('is an owner-only event', () => {
    expect(getEventDef('order_created').roles).toEqual(['admin', 'super_admin']);
  });

  it('tells the owner "You have a new order" with the order, the customer and the total in the order currency', async () => {
    await notifyOwnerNewOrder({ id: 12, totalAmount: 210, currency: 'GHS', customer }, 5);
    expect(mockNotify).toHaveBeenCalledTimes(1);
    const call = mockNotify.mock.calls[0][0];
    expect(call).toMatchObject({ event: 'order_created', recipients: 'owner', actorId: 5, subject: { type: 'order', id: 12 }, title: 'You have a new order' });
    expect(call.message).toBe('Order #12 from John Doe · GH₵210');
    expect(call.title).not.toMatch(/assigned/i);
  });

  it('never throws when the notice fails: the order is already saved', async () => {
    mockNotify.mockRejectedValue(new Error('boom'));
    await expect(notifyOwnerNewOrder({ id: 1, totalAmount: 5, currency: 'GHS' })).resolves.toBeUndefined();
  });

  it('fires once when an order is created (admin or webhook path)', async () => {
    (prismaMock.customer.findUnique as any).mockResolvedValue(customer);
    (prismaMock.product.findMany as any).mockResolvedValue([product]);
    (prismaMock.order.count as any).mockResolvedValue(0);
    const order = { id: 7, customerId: 1, totalAmount: 210, currency: 'GHS', status: 'pending_confirmation', customer, orderItems: [] };
    (prismaMock.$transaction as any).mockImplementation(async (cb: any) => cb({
      order: { create: jest.fn().mockResolvedValue(order), count: jest.fn().mockResolvedValue(0) },
      product: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue(product) },
      customer: { update: jest.fn().mockResolvedValue(customer) },
    }));
    await orderService.createOrder({
      customerId: 1, orderItems: [{ productId: 1, quantity: 2, unitPrice: 100 }], subtotal: 200, shippingCost: 10, discount: 0,
      totalAmount: 210, deliveryAddress: '123 Main St', deliveryState: 'NY', deliveryArea: 'Manhattan', createdById: 1,
    } as any);
    const events = mockNotify.mock.calls.map((c) => c[0].event);
    expect(events.filter((e) => e === 'order_created')).toHaveLength(1);
    expect(mockNotify.mock.calls[0][0]).toMatchObject({ title: 'You have a new order', recipients: 'owner', actorId: 1 });
  });

  it('does not fire for rows of a bulk import', async () => {
    (prismaMock.order.findMany as any).mockResolvedValue([]);
    (prismaMock.$transaction as any).mockResolvedValue({ order: { id: 9, customerId: 1, status: 'pending_confirmation', totalAmount: 100, customer }, moved: undefined });
    const result = await orderService.bulkImportOrders([{
      customerFirstName: 'A', customerLastName: 'B', customerPhone: '0501111111', deliveryAddress: 'X', deliveryState: 'Greater Accra',
      deliveryArea: 'Accra', totalAmount: 100, orderDate: new Date(),
    } as any], 1, undefined, undefined, true);
    expect(result.success).toBe(1);
    expect(mockNotify).not.toHaveBeenCalled();
  });
});
