import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { prismaMock } from '../mocks/prisma.mock';
import { DeliveryService } from '../../services/deliveryService';
import { recordDeliveryAttempt } from '../../services/deliveryAttemptHook';
import * as tenantContext from '../../utils/tenantContext';
import { useTestTenant } from '../mocks/tenant.mock';

jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../services/glAccountService', () => ({ GLAccountService: { getAccountIdByCode: jest.fn().mockResolvedValue(10) } }));
jest.mock('../../services/orderStateMachine', () => ({
  ...(jest.requireActual('../../services/orderStateMachine') as object),
  transitionOrder: jest.fn(),
}));
import { transitionOrder } from '../../services/orderStateMachine';
const mockedTransition = transitionOrder as unknown as jest.MockedFunction<(...args: any[]) => Promise<any>>;

// Nothing creates delivery rows at assignment: the agent's order has none, and the agent must still complete it.
describe('delivery with no row yet', () => {
  useTestTenant();
  const R2 = 'https://img.r2-test.example';
  const order = { id: 7, tenantId: 'tenant-a', deliveryAgentId: 2, codAmount: 210 };
  let service: DeliveryService;
  let tx: any;
  let prevR2: string | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    prevR2 = process.env.R2_PUBLIC_URL;
    process.env.R2_PUBLIC_URL = R2;
    service = new DeliveryService();
    jest.spyOn(tenantContext, 'getTenantId').mockReturnValue('tenant-a');
    mockedTransition.mockReset();
    mockedTransition.mockResolvedValue({ changed: true, gl: null, afterCommit: jest.fn() });
    tx = {
      delivery: {
        upsert: jest.fn().mockResolvedValue({ id: 55 }),
        update: jest.fn().mockResolvedValue({ id: 55, actualDeliveryTime: new Date() }),
      },
      transaction: { create: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    (prismaMock.$transaction as any).mockImplementation(async (cb: any) => cb(tx));
    (prismaMock.delivery.findUnique as any).mockResolvedValue(null);
    (prismaMock.order.findUnique as any).mockResolvedValue(order);
  });

  const data = { codAmount: 210, proofType: 'photo', proofData: `${R2}/proof/a.jpg`, recipientName: 'Ama' } as any;

  it('creates the row in the transaction, delivers the order and keeps the proof photo', async () => {
    const res = await service.completeDelivery('-7', data, '2', { id: 2, role: 'delivery_agent' });
    expect(res.message).toBe('Delivery completed successfully');
    expect(tx.delivery.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderId: 7 },
      create: expect.objectContaining({ tenantId: 'tenant-a', orderId: 7, agentId: 2, scheduledTime: expect.any(Date) }),
    }));
    expect(tx.delivery.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 55 },
      data: expect.objectContaining({ proofImageUrl: `${R2}/proof/a.jpg` }),
    }));
    expect(mockedTransition).toHaveBeenCalledWith(7, 'delivered', expect.anything(), expect.objectContaining({ tx }));
    expect(tx.transaction.create).toHaveBeenCalledTimes(1);
  });

  it('refuses an order that is already delivered and writes nothing', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValueOnce({ ...order, status: 'delivered' });
    await expect(service.completeDelivery('-7', data, '2', { id: 2, role: 'delivery_agent' })).rejects.toMatchObject({ statusCode: 400 });
    expect(tx.delivery.upsert).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('adds no second cash entry when the move changed nothing', async () => {
    mockedTransition.mockResolvedValueOnce({ changed: false, gl: null, afterCommit: jest.fn() });
    await service.completeDelivery('-7', data, '2', { id: 2, role: 'delivery_agent' });
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('refuses an agent who is not on the order', async () => {
    await expect(service.completeDelivery('-7', data, '3', { id: 3, role: 'delivery_agent' }))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(tx.delivery.upsert).not.toHaveBeenCalled();
  });

  it('404s for an order that does not exist and 400s for one with no agent', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValueOnce(null);
    await expect(service.completeDelivery('-99', data, '2', { id: 2, role: 'delivery_agent' })).rejects.toMatchObject({ statusCode: 404 });
    (prismaMock.order.findUnique as any).mockResolvedValueOnce({ ...order, deliveryAgentId: null });
    await expect(service.completeDelivery('-7', data, '1', { id: 1, role: 'admin' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('by-order lookup makes the row for the assigned agent so the app gets a real id', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue({
      ...order, createdAt: new Date(), updatedAt: new Date(), delivery: null, customer: null, orderItems: [], deliveryAgent: null,
    });
    (prismaMock.delivery.upsert as any).mockResolvedValue({
      id: 55, scheduledTime: new Date(), actualDeliveryTime: null, deliveryAttempts: 0, createdAt: new Date(), updatedAt: new Date(),
    });
    const result = await service.getDeliveryByOrderId(7, 2);
    expect(result.id).toBe(55);
    expect(prismaMock.delivery.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { orderId: 7 } }));
  });

  it('by-order lookup by an admin writes nothing', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue({
      ...order, createdAt: new Date(), updatedAt: new Date(), delivery: null, customer: null, orderItems: [], deliveryAgent: null,
    });
    await service.getDeliveryByOrderId(7);
    expect(prismaMock.delivery.upsert).not.toHaveBeenCalled();
  });

  it('a failed attempt makes the row too and keeps the attempt count on it', async () => {
    const t: any = {
      deliveryAttempt: { create: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(1) },
      delivery: { upsert: jest.fn().mockResolvedValue({}) },
    };
    await recordDeliveryAttempt(t, { id: 7, tenantId: 'tenant-a', deliveryAgentId: 2 }, 'failed_delivery', {});
    expect(t.delivery.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderId: 7 }, update: { deliveryAttempts: 1 },
      create: expect.objectContaining({ orderId: 7, agentId: 2, deliveryAttempts: 1 }),
    }));
  });
});
