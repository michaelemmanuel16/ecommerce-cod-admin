import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { prismaMock } from '../mocks/prisma.mock';
import { DeliveryService } from '../../services/deliveryService';
import { AppError } from '../../middleware/errorHandler';
import { OrderStatus, DeliveryProofType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { GLAccountService } from '../../services/glAccountService';
import * as tenantContext from '../../utils/tenantContext';
import { useTestTenant } from '../mocks/tenant.mock';

// Mock logger
jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock GLAccountService
jest.mock('../../services/glAccountService', () => ({
  GLAccountService: {
    getAccountIdByCode: jest.fn().mockResolvedValue(10),
  },
}));

// The state machine has its own tests; here deliveryService is checked to hand each move to it.
jest.mock('../../services/orderStateMachine', () => ({
  ...(jest.requireActual('../../services/orderStateMachine') as object),
  transitionOrder: jest.fn(),
}));
import { transitionOrder } from '../../services/orderStateMachine';
const mockedTransition = transitionOrder as unknown as jest.MockedFunction<(...args: any[]) => Promise<any>>;

describe('DeliveryService', () => {
  useTestTenant();
  let deliveryService: DeliveryService;

  beforeEach(() => {
    jest.clearAllMocks();
    deliveryService = new DeliveryService();
    (GLAccountService.getAccountIdByCode as jest.Mock).mockResolvedValue(10);
    // GL writes require a resolvable tenant; in production these run inside an
    // authenticated request. Mirror that ambient context here.
    jest.spyOn(tenantContext, 'getTenantId').mockReturnValue('tenant-a');
    mockedTransition.mockReset();
    mockedTransition.mockResolvedValue({
      changed: true, gl: { revenue: { id: 1, entryNumber: 'JE-001' }, revenueOrder: { id: 1, orderItems: [], deliveryAgentId: null, codAmount: 0 } }, afterCommit: jest.fn(),
    });
  });

  describe('completeDelivery', () => {
    const mockDelivery = {
      id: 1,
      orderId: 1,
      agentId: 2,
      actualDeliveryTime: null,
      order: {
        id: 1,
        orderNumber: '1001',
        codAmount: 210
      }
    };

    const completeData = {
      codAmount: 210,
      proofType: 'signature' as DeliveryProofType,
      proofData: 'John Doe signature',
      recipientName: 'John Doe',
      recipientPhone: '+1234567890'
    };

    it('should complete delivery successfully', async () => {
      (prismaMock.delivery.findUnique as any).mockResolvedValue(mockDelivery);
      (prismaMock.$transaction as any).mockImplementation(async (callback: any) => {
        return callback({
          delivery: {
            update: jest.fn().mockResolvedValue(mockDelivery)
          },
          order: {
            findUnique: jest.fn().mockResolvedValue({
              id: 1,
              totalAmount: 210,
              orderItems: [{
                quantity: 2,
                unitPrice: 100,
                product: {
                  name: 'Test Product',
                  cogs: new Decimal(50)
                }
              }],
              customerRepId: 1,
              deliveryAgent: { id: 2, commissionAmount: new Decimal(10) },
              customerRep: { id: 1, commissionAmount: new Decimal(10) }
            }),
            update: jest.fn().mockResolvedValue({})
          },
          transaction: {
            create: jest.fn().mockResolvedValue({})
          },
          agentCollection: {
            create: jest.fn().mockResolvedValue({ id: 1 })
          },
          agentBalance: {
            upsert: jest.fn().mockResolvedValue({})
          },
          journalEntry: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockResolvedValue({ id: 1, entryNumber: 'JE-001', transactions: [] })
          },
          accountTransaction: {
            createMany: jest.fn().mockResolvedValue({})
          },
          product: {
            update: jest.fn().mockResolvedValue({})
          },
          user: {
            findUnique: jest.fn().mockResolvedValue({
              id: 1,
              commissionAmount: new Decimal(10)
            })
          },
          account: {
            findUnique: jest.fn().mockResolvedValue({
              normalBalance: 'debit',
              currentBalance: new Decimal(0)
            }),
            update: jest.fn().mockResolvedValue({})
          },
          $queryRaw: jest.fn().mockResolvedValue([])
        });
      });

      const result = await deliveryService.completeDelivery(
        '1',
        completeData as any,
        1
      );

      expect(result.message).toBe('Delivery completed successfully');
      expect(result.glEntry).toEqual({ id: 1, entryNumber: 'JE-001' });
      expect(mockedTransition).toHaveBeenCalledWith(1, 'delivered', expect.objectContaining({ kind: 'system' }),
        expect.objectContaining({ postRevenueAlways: true, paymentStatus: 'collected' }));
    });

    describe('proof photo link', () => {
      const R2 = 'https://img.r2-test.example';
      let prevR2: string | undefined;
      let updateData: any;

      beforeEach(() => {
        prevR2 = process.env.R2_PUBLIC_URL;
        process.env.R2_PUBLIC_URL = R2;
        updateData = undefined;
        (prismaMock.delivery.findUnique as any).mockResolvedValue(mockDelivery);
        (prismaMock.$transaction as any).mockImplementation(async (callback: any) => callback({
          delivery: {
            update: jest.fn().mockImplementation(async (args: any) => { updateData = args.data; return mockDelivery; })
          },
          order: {
            findUnique: jest.fn().mockResolvedValue({
              id: 1,
              totalAmount: 210,
              orderItems: [{
                quantity: 2,
                unitPrice: 100,
                product: {
                  name: 'Test Product',
                  cogs: new Decimal(50)
                }
              }],
              customerRepId: 1,
              deliveryAgent: { id: 2, commissionAmount: new Decimal(10) },
              customerRep: { id: 1, commissionAmount: new Decimal(10) }
            }),
            update: jest.fn().mockResolvedValue({})
          },
          transaction: {
            create: jest.fn().mockResolvedValue({})
          },
          agentCollection: {
            create: jest.fn().mockResolvedValue({ id: 1 })
          },
          agentBalance: {
            upsert: jest.fn().mockResolvedValue({})
          },
          journalEntry: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockResolvedValue({ id: 1, entryNumber: 'JE-001', transactions: [] })
          },
          accountTransaction: {
            createMany: jest.fn().mockResolvedValue({})
          },
          product: {
            update: jest.fn().mockResolvedValue({})
          },
          user: {
            findUnique: jest.fn().mockResolvedValue({
              id: 1,
              commissionAmount: new Decimal(10)
            })
          },
          account: {
            findUnique: jest.fn().mockResolvedValue({
              normalBalance: 'debit',
              currentBalance: new Decimal(0)
            }),
            update: jest.fn().mockResolvedValue({})
          },
          $queryRaw: jest.fn().mockResolvedValue([])
        }));
      });
      afterEach(() => {
        if (prevR2 === undefined) delete process.env.R2_PUBLIC_URL;
        else process.env.R2_PUBLIC_URL = prevR2;
      });

      const complete = (proofType: string, proofData: string) =>
        deliveryService.completeDelivery('1', { ...completeData, proofType, proofData } as any, 1);

      it('stores an R2 photo link in proofImageUrl', async () => {
        await complete('photo', `${R2}/products/t1/proof-1.jpg`);
        expect(updateData.proofImageUrl).toBe(`${R2}/products/t1/proof-1.jpg`);
        expect(updateData.proofData).toBe(`${R2}/products/t1/proof-1.jpg`);
      });

      it('stores a local upload photo link in proofImageUrl', async () => {
        await complete('photo', '/uploads/proof-1761500000000-123456789.jpg');
        expect(updateData.proofImageUrl).toBe('/uploads/proof-1761500000000-123456789.jpg');
      });

      it('does not store an external photo link in proofImageUrl', async () => {
        await complete('photo', 'https://evil.example/x.png');
        expect(updateData.proofImageUrl).toBeUndefined();
      });

      it('leaves proofImageUrl empty for OTP and signature proofs', async () => {
        await complete('otp', `${R2}/products/t1/proof-1.jpg`);
        expect(updateData.proofImageUrl).toBeUndefined();
        await complete('signature', 'John Doe signature');
        expect(updateData.proofImageUrl).toBeUndefined();
      });
    });
  });
});
