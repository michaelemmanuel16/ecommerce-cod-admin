import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Mock server module to prevent it from starting
jest.mock('../../server', () => {
  const m = {
    emit: jest.fn(),
    to: jest.fn(),
  };
  m.to.mockReturnValue(m);
  return { io: m };
});
import { prismaMock } from '../mocks/prisma.mock';
jest.mock('../../services/orderService', () => ({ __esModule: true, default: { createOrder: jest.fn() } }));
import orderService from '../../services/orderService';
import { WebhookService } from '../../services/webhookService';
import { AppError } from '../../middleware/errorHandler';
import crypto from 'crypto';

describe('WebhookService', () => {
  let webhookService: WebhookService;

  beforeEach(() => {
    webhookService = new WebhookService();
    // resetMocks wipes the implementation between tests
    (orderService.createOrder as any).mockResolvedValue({ id: 1 });
  });

  describe('verifySignature', () => {
    it('should verify valid signature correctly', () => {
      const payload = JSON.stringify({ order: 'test' });
      const secret = 'test-secret';

      const hmac = crypto.createHmac('sha256', secret);
      const validSignature = hmac.update(payload).digest('hex');

      const result = webhookService.verifySignature(payload, validSignature, secret);

      expect(result).toBe(true);
    });

    it('should verify signature with sha256= prefix', () => {
      const payload = JSON.stringify({ order: 'test' });
      const secret = 'test-secret';

      const hmac = crypto.createHmac('sha256', secret);
      const digest = hmac.update(payload).digest('hex');
      const validSignature = `sha256=${digest}`;

      const result = webhookService.verifySignature(payload, validSignature, secret);

      expect(result).toBe(true);
    });

    it('should reject invalid signature', () => {
      const payload = JSON.stringify({ order: 'test' });
      const secret = 'test-secret';
      const invalidSignature = 'invalid-signature';

      const result = webhookService.verifySignature(payload, invalidSignature, secret);

      expect(result).toBe(false);
    });

    it('should handle verification errors gracefully', () => {
      const result = webhookService.verifySignature('', '', '');

      expect(result).toBe(false);
    });
  });

  describe('processWebhook', () => {
    const webhookConfig = {
      id: 'config-1',
      tenantId: 'tenant-1',
      name: 'Test Webhook',
      url: 'https://example.com/webhook',
      secret: 'test-secret',
      apiKey: 'test-api-key',
      isActive: true,
      fieldMapping: {
        customerPhone: 'customer_phone',
        deliveryAddress: 'address',
        totalAmount: 'amount'
      }
    };

    const webhookBody = {
      customer_phone: '+1234567890',
      address: '123 Main St',
      amount: 100,
      city: 'New York',
      state: 'NY',
      zip: '10001',
      area: 'Manhattan'
    };

    // Generate valid signature for the webhook body
    const generateSignature = (body: any, secret: string) => {
      const hmac = crypto.createHmac('sha256', secret);
      return hmac.update(JSON.stringify(body)).digest('hex');
    };

    const webhookData = {
      signature: generateSignature(webhookBody, 'test-secret'),
      apiKey: 'test-api-key',
      body: webhookBody,
      headers: { 'content-type': 'application/json' },
      endpoint: '/api/webhooks/receive',
      method: 'POST'
    };

    it('should process webhook successfully with valid API key', async () => {
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue(webhookConfig as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      prismaMock.customer.findMany.mockResolvedValue([{
        id: 'customer-1',
        phoneNumber: '+1234567890'
      } as any]);

      prismaMock.order.count.mockResolvedValue(0);
      prismaMock.order.create.mockResolvedValue({
        id: 'order-1',
        orderNumber: '1001'
      } as any);

      const result = await webhookService.processWebhook(webhookData);

      expect(result.message).toBe('Webhook processed');
      expect(result.results.success).toBe(1);
      expect(result.results.failed).toBe(0);
    });

    it('should throw error with invalid API key', async () => {
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue(null);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      await expect(
        webhookService.processWebhook(webhookData)
      ).rejects.toThrow(new AppError('Invalid API key', 401));
    });

    it('should reject when requireSignature is on but the header is missing (no fail-open bypass)', async () => {
      // Security: when a config opts into signature enforcement, omitting the
      // signature header must NOT skip verification (previously it did).
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue({ ...webhookConfig, requireSignature: true } as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      const { signature: _omit, ...unsignedData } = webhookData;

      await expect(
        webhookService.processWebhook(unsignedData as any)
      ).rejects.toThrow(new AppError('Invalid webhook signature', 401));
      // Never reached order creation.
      expect(prismaMock.order.create).not.toHaveBeenCalled();
    });

    it('should process unsigned webhooks when requireSignature is off (e.g. WPForms)', async () => {
      // Default-off: integrations that authenticate by API key / unique URL and
      // cannot HMAC the body must keep working without a signature header.
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue({ ...webhookConfig, requireSignature: false } as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      prismaMock.customer.findMany.mockResolvedValue([{ id: 'customer-1', phoneNumber: '+1234567890' } as any]);
      prismaMock.order.count.mockResolvedValue(0);
      prismaMock.order.create.mockResolvedValue({ id: 'order-1', orderNumber: '1001' } as any);

      const { signature: _omit, ...unsignedData } = webhookData;

      const result = await webhookService.processWebhook(unsignedData as any);
      expect(result.results.success).toBe(1);
    });

    it('should create new customer if not exists', async () => {
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue(webhookConfig as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      prismaMock.customer.findMany.mockResolvedValue([]);
      prismaMock.customer.create.mockResolvedValue({
        id: 'customer-new',
        phoneNumber: '+1234567890'
      } as any);

      prismaMock.order.count.mockResolvedValue(0);
      prismaMock.order.create.mockResolvedValue({
        id: 'order-1',
        orderNumber: '1001'
      } as any);

      const result = await webhookService.processWebhook(webhookData);

      expect(result.results.success).toBe(1);
      expect(prismaMock.customer.create).toHaveBeenCalled();
    });

    it('should handle multiple orders in webhook', async () => {
      const multiOrderBody = {
        orders: [
          webhookBody,
          { ...webhookBody, customer_phone: '+9876543210' }
        ]
      };
      const multiOrderData = {
        ...webhookData,
        body: multiOrderBody,
        signature: generateSignature(multiOrderBody, 'test-secret')
      };

      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue(webhookConfig as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      prismaMock.customer.findMany.mockResolvedValue([]);
      // Return different phone numbers so fingerprints are distinct
      prismaMock.customer.create
        .mockResolvedValueOnce({ id: 'customer-1', phoneNumber: '+1234567890' } as any)
        .mockResolvedValueOnce({ id: 'customer-2', phoneNumber: '+9876543210' } as any);

      prismaMock.order.count.mockResolvedValue(0);
      prismaMock.order.create.mockResolvedValue({
        id: 'order-1',
        orderNumber: '1001'
      } as any);

      const result = await webhookService.processWebhook(multiOrderData);

      expect(result.results.success).toBe(2);
      expect(orderService.createOrder).toHaveBeenCalledTimes(2);
    });

    it('should log failed orders and continue processing', async () => {
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue(webhookConfig as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);

      prismaMock.customer.findMany.mockResolvedValue([]);
      prismaMock.customer.create.mockRejectedValue(new Error('Database error'));

      const result = await webhookService.processWebhook(webhookData);

      expect(result.results.failed).toBe(1);
      expect(result.results.errors).toHaveLength(1);
      expect(result.results.errors[0].error).toBe('Database error');
    });

    it('should reject an unknown API key and not write a log row (no tenant to own it)', async () => {
      prismaMock.webhookConfig.findFirst.mockResolvedValue(null);

      await expect(
        webhookService.processWebhook(webhookData)
      ).rejects.toMatchObject({ message: 'Invalid API key', statusCode: 401 });

      expect(prismaMock.webhookLog.create).not.toHaveBeenCalled();
    });

    it('should refuse a webhook config that has no tenant and process nothing', async () => {
      prismaMock.webhookConfig.findFirst.mockResolvedValue({ ...webhookConfig, tenantId: null } as any);

      await expect(
        webhookService.processWebhook(webhookData)
      ).rejects.toMatchObject({ message: 'Invalid API key', statusCode: 401 });

      expect(prismaMock.webhookLog.create).not.toHaveBeenCalled();
      expect(prismaMock.customer.create).not.toHaveBeenCalled();
      expect(prismaMock.order.create).not.toHaveBeenCalled();
    });

    it('should refuse a unique-URL webhook config that has no tenant with 404', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ ...webhookConfig, tenantId: null } as any);

      await expect(
        webhookService.processWebhookByUniqueUrl({
          uniqueUrl: 'abc', body: webhookData.body, headers: {}, endpoint: '/x', method: 'POST',
        } as any)
      ).rejects.toMatchObject({ message: 'Webhook not found', statusCode: 404 });

      expect(prismaMock.webhookLog.create).not.toHaveBeenCalled();
      expect(prismaMock.customer.create).not.toHaveBeenCalled();
    });

    it('should write the log row with the tenant and config of the webhook', async () => {
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
      prismaMock.webhookConfig.findFirst.mockResolvedValue(webhookConfig as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);
      prismaMock.customer.findMany.mockResolvedValue([]);
      prismaMock.customer.create.mockRejectedValue(new Error('Database error'));

      await webhookService.processWebhook(webhookData);

      expect(prismaMock.webhookLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ tenantId: 'tenant-1', webhookConfigId: 'config-1' }),
      });
    });
  });

  describe('createWebhook', () => {
    const createData = {
      name: 'Shopify Orders',
      url: 'https://example.com/webhook',
      secret: 'secret-key-1234567890',
      apiKey: 'api-key',
      fieldMapping: {
        customerPhone: 'customer_phone',
        totalAmount: 'amount'
      },
      headers: {
        'Authorization': 'Bearer token'
      }
    };

    it('should create webhook configuration', async () => {
      const mockWebhook = {
        id: 'webhook-1',
        ...createData,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date()
      };

      prismaMock.webhookConfig.create.mockResolvedValue(mockWebhook as any);

      const webhook = await webhookService.createWebhook(createData);

      expect(webhook).toBeDefined();
      expect(webhook.name).toBe('Shopify Orders');
      expect(prismaMock.webhookConfig.create).toHaveBeenCalled();
      // the API never shows the secret or a header value in full
      expect(webhook.secret).toBe('********7890');
      expect(webhook.headers).toEqual({ Authorization: '********oken' });
    });

    it('should refuse a secret shorter than 16 characters', async () => {
      await expect(webhookService.createWebhook({ ...createData, secret: 'a'.repeat(15) }))
        .rejects.toMatchObject({ statusCode: 400, errorCode: 'SECRET_TOO_SHORT' });
      expect(prismaMock.webhookConfig.create).not.toHaveBeenCalled();
    });
  });

  describe('testWebhook', () => {
    const webhookConfig = {
      id: 'webhook-1',
      fieldMapping: {
        customerPhone: 'customer_phone',
        deliveryAddress: 'address',
        totalAmount: 'amount'
      }
    };

    const sampleData = {
      customer_phone: '+1234567890',
      address: '123 Main St',
      amount: 100
    };

    it('should test field mapping successfully', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue(webhookConfig as any);

      const result = await webhookService.testWebhook('webhook-1', sampleData);

      expect(result.message).toBe('Webhook test successful');
      expect(result.mappedData.customerPhone).toBe('+1234567890');
      expect(result.mappedData.deliveryAddress).toBe('123 Main St');
      expect(result.mappedData.totalAmount).toBe(100);
      expect(result.sampleData).toEqual(sampleData);
    });

    it('should throw error when webhook not found', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue(null);

      await expect(
        webhookService.testWebhook('webhook-1', sampleData)
      ).rejects.toThrow(new AppError('Webhook not found', 404));
    });
  });

  describe('retryWebhook', () => {
    const webhookLog = {
      id: 'log-1',
      webhookConfigId: 1,
      endpoint: '/api/webhooks/receive',
      method: 'POST',
      body: {
        customer_phone: '+1234567890',
        amount: 100
      },
      headers: {},
      success: false,
      statusCode: 200,
      webhookConfig: {
        id: 1,
        tenantId: 'tenant-1',
        isActive: true,
        fieldMapping: {}
      }
    };

    it('should retry failed webhook into a new log row', async () => {
      prismaMock.webhookLog.findUnique.mockResolvedValue(webhookLog as any);
      prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-2' } as any);
      prismaMock.webhookLog.update.mockResolvedValue({} as any);
      prismaMock.customer.findMany.mockResolvedValue([{ id: 'customer-1' } as any]);

      const result = await webhookService.retryWebhook('log-1' as any);

      expect(result.logId).toBe('log-2');
      expect(prismaMock.webhookLog.create).toHaveBeenCalledTimes(1);
    });

    it('should throw error when log not found', async () => {
      prismaMock.webhookLog.findUnique.mockResolvedValue(null);

      await expect(
        webhookService.retryWebhook('log-1' as any)
      ).rejects.toThrow(new AppError('Webhook log not found', 404));
    });

    it('should refuse to retry a successful webhook with 409', async () => {
      prismaMock.webhookLog.findUnique.mockResolvedValue({ ...webhookLog, success: true } as any);

      await expect(
        webhookService.retryWebhook('log-1' as any)
      ).rejects.toMatchObject({ statusCode: 409 });
    });
  });

  describe('getWebhookStats', () => {
    beforeEach(() => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ id: 'webhook-1' } as any);
    });

    it('should calculate webhook statistics correctly', async () => {
      const mockLogs = [
        { processedAt: new Date(), success: true },
        { processedAt: new Date(), success: true },
        { processedAt: new Date(), success: false }
      ];

      prismaMock.webhookLog.count
        .mockResolvedValueOnce(3) // totalLogs
        .mockResolvedValueOnce(2) // successLogs
        .mockResolvedValueOnce(1); // failedLogs

      prismaMock.webhookLog.findMany.mockResolvedValue(mockLogs as any);

      const stats = await webhookService.getWebhookStats('webhook-1', { days: 30 });

      expect(stats.totalRequests).toBe(3);
      expect(stats.successfulRequests).toBe(2);
      expect(stats.failedRequests).toBe(1);
      expect(stats.successRate).toBe(66.66666666666666); // 2/3 * 100
      expect(stats.recentActivity).toHaveLength(3);
    });

    it('should handle webhooks with no requests', async () => {
      prismaMock.webhookLog.count.mockResolvedValue(0);
      prismaMock.webhookLog.findMany.mockResolvedValue([]);

      const stats = await webhookService.getWebhookStats('webhook-1');

      expect(stats.totalRequests).toBe(0);
      expect(stats.successfulRequests).toBe(0);
      expect(stats.failedRequests).toBe(0);
      expect(stats.successRate).toBe(0);
    });
  });

  describe('deleteWebhook', () => {
    it('should delete webhook configuration', async () => {
      const mockWebhook = {
        id: 'webhook-1',
        name: 'Test Webhook'
      };

      prismaMock.webhookConfig.findUnique.mockResolvedValue(mockWebhook as any);
      prismaMock.webhookConfig.delete.mockResolvedValue(mockWebhook as any);

      const result = await webhookService.deleteWebhook('webhook-1');

      expect(result.message).toBe('Webhook deleted successfully');
      expect(prismaMock.webhookConfig.delete).toHaveBeenCalled();
    });

    it('should throw error when webhook not found', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue(null);

      await expect(
        webhookService.deleteWebhook('webhook-1')
      ).rejects.toThrow(new AppError('Webhook not found', 404));
    });
  });

  describe('updateWebhook', () => {
    const mockWebhook = {
      id: 'webhook-1',
      name: 'Old Name'
    };

    it('should update webhook configuration', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue(mockWebhook as any);
      prismaMock.webhookConfig.update.mockResolvedValue({
        ...mockWebhook,
        name: 'New Name'
      } as any);

      const updated = await webhookService.updateWebhook('webhook-1', {
        name: 'New Name'
      });

      expect(updated.name).toBe('New Name');
      expect(prismaMock.webhookConfig.update).toHaveBeenCalled();
    });

    it('should throw error when webhook not found', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue(null);

      await expect(
        webhookService.updateWebhook('webhook-1', { name: 'New Name' })
      ).rejects.toThrow(new AppError('Webhook not found', 404));
    });
  });

  describe('getWebhookLogs', () => {
    it('should return paginated webhook logs', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ id: 'webhook-1' } as any);
      const mockLogs = [
        { id: 'log-1', endpoint: '/api/webhooks', success: true },
        { id: 'log-2', endpoint: '/api/webhooks', success: false }
      ];

      prismaMock.webhookLog.findMany.mockResolvedValue(mockLogs as any);
      prismaMock.webhookLog.count.mockResolvedValue(2);

      const result = await webhookService.getWebhookLogs('webhook-1', {
        page: 1,
        limit: 20
      });

      expect(result.logs).toHaveLength(2);
      expect(result.pagination.total).toBe(2);
      expect(result.pagination.pages).toBe(1);
    });
  });

  describe('tracking form (COD-200)', () => {
    const baseCreate = {
      name: 'Goshop', url: 'https://example.com/webhook', secret: 'secret-key-1234567890',
      fieldMapping: { customerPhone: 'phone_number' },
    };
    const formRow = { id: 7, name: 'Main form', pixelConfig: { facebookPixelId: '123456789', metaCapiAccessToken: 'SECRET-TOKEN' } };

    it('rejects a form that is not in the current tenant with 400', async () => {
      // the tenant extension scopes findFirst, so another tenant's form id finds nothing
      prismaMock.checkoutForm.findFirst.mockResolvedValue(null);
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ id: 1, secret: 'x'.repeat(16), headers: {} } as any);

      await expect(webhookService.createWebhook({ ...baseCreate, trackingFormId: 99 }))
        .rejects.toMatchObject({ statusCode: 400, message: 'Checkout form not found' });
      await expect(webhookService.updateWebhook(1, { trackingFormId: 99 }))
        .rejects.toMatchObject({ statusCode: 400, message: 'Checkout form not found' });
      expect(prismaMock.webhookConfig.create).not.toHaveBeenCalled();
      expect(prismaMock.webhookConfig.update).not.toHaveBeenCalled();
    });

    it('rejects a trackingFormId that is not a number or null', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ id: 1, secret: 'x'.repeat(16), headers: {} } as any);
      await expect(webhookService.updateWebhook(1, { trackingFormId: '7' as any }))
        .rejects.toMatchObject({ statusCode: 400, errorCode: 'INVALID_TRACKING_FORM' });
    });

    it('saves a form of this tenant on create', async () => {
      prismaMock.checkoutForm.findFirst.mockResolvedValue({ id: 7 } as any);
      prismaMock.webhookConfig.create.mockResolvedValue({ id: 1, ...baseCreate, trackingFormId: 7, trackingForm: formRow } as any);

      await webhookService.createWebhook({ ...baseCreate, trackingFormId: 7 });

      expect(prismaMock.checkoutForm.findFirst).toHaveBeenCalledWith({ where: { id: 7 }, select: { id: true } });
      expect((prismaMock.webhookConfig.create.mock.calls[0][0] as any).data.trackingFormId).toBe(7);
    });

    it('null clears the link on update without a form lookup', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ id: 1, secret: 'x'.repeat(16), headers: {} } as any);
      prismaMock.webhookConfig.update.mockResolvedValue({ id: 1, secret: 'x'.repeat(16), headers: {}, trackingFormId: null, trackingForm: null } as any);

      const result = await webhookService.updateWebhook(1, { trackingFormId: null });

      expect((prismaMock.webhookConfig.update.mock.calls[0][0] as any).data.trackingFormId).toBeNull();
      expect(prismaMock.checkoutForm.findFirst).not.toHaveBeenCalled();
      expect(result.trackingForm).toBeNull();
    });

    it('leaves the link alone when trackingFormId is not sent', async () => {
      prismaMock.webhookConfig.findUnique.mockResolvedValue({ id: 1, secret: 'x'.repeat(16), headers: {} } as any);
      prismaMock.webhookConfig.update.mockResolvedValue({ id: 1, secret: 'x'.repeat(16), headers: {}, trackingForm: null } as any);

      await webhookService.updateWebhook(1, { name: 'Renamed' });

      expect((prismaMock.webhookConfig.update.mock.calls[0][0] as any).data).not.toHaveProperty('trackingFormId');
    });

    it('reads return id, name and pixel id, never the token', async () => {
      const row = { id: 1, secret: 'x'.repeat(16), headers: {}, trackingFormId: 7, trackingForm: formRow };
      prismaMock.webhookConfig.findMany.mockResolvedValue([row] as any);
      prismaMock.webhookConfig.findUnique.mockResolvedValue(row as any);

      const list = await webhookService.getAllWebhooks();
      const one = await webhookService.getWebhookById(1);

      for (const w of [list[0], one]) {
        expect(w.trackingForm).toEqual({ id: 7, name: 'Main form', facebookPixelId: '123456789' });
        expect(JSON.stringify(w)).not.toContain('SECRET-TOKEN');
      }
      // the query selects only id, name and pixelConfig of the form
      expect((prismaMock.webhookConfig.findMany.mock.calls[0][0] as any).include.trackingForm)
        .toEqual({ select: { id: true, name: true, pixelConfig: true } });
    });

    it('shows a null pixel id when the form has no pixel set', async () => {
      const row = { id: 1, secret: 'x'.repeat(16), headers: {}, trackingForm: { id: 8, name: 'Bare', pixelConfig: null } };
      prismaMock.webhookConfig.findUnique.mockResolvedValue(row as any);

      const one = await webhookService.getWebhookById(1);

      expect(one.trackingForm).toEqual({ id: 8, name: 'Bare', facebookPixelId: null });
    });
  });
});

describe('WebhookService ad data capture (M8b)', () => {
  const webhookService = new WebhookService();
  const baseConfig = {
    id: 42,
    tenantId: 'tenant-1',
    name: 'Store',
    apiKey: 'test-api-key',
    isActive: true,
    fieldMapping: { customerPhone: 'customer_phone', deliveryAddress: 'address', totalAmount: 'amount' } as Record<string, string>,
  };
  const buyerBody = { customer_phone: '+1234567890', address: '1 Main St', amount: 100 };

  const run = async (
    body: Record<string, unknown>,
    fieldMapping: Record<string, string> = baseConfig.fieldMapping,
    headers: Record<string, string> = { 'content-type': 'application/json' },
  ) => {
    (orderService.createOrder as any).mockResolvedValue({ id: 1 });
    prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
    prismaMock.webhookConfig.findFirst.mockResolvedValue({ ...baseConfig, fieldMapping } as any);
    prismaMock.webhookLog.update.mockResolvedValue({} as any);
    prismaMock.customer.findMany.mockResolvedValue([{ id: 7, phoneNumber: '+1234567890' } as any]);
    prismaMock.order.count.mockResolvedValue(0);
    const result = await webhookService.processWebhook({
      apiKey: 'test-api-key', body, headers, endpoint: '/api/webhooks/receive', method: 'POST',
    } as any);
    expect(result.results.failed).toBe(0);
    return (orderService.createOrder as any).mock.calls[0][0];
  };

  it('reads ad keys from the mapped data first', async () => {
    const call = await run(
      { ...buyerBody, my_campaign: 'camp-mapped', utm_campaign: 'camp-raw', pixel_cookie: 'fb.1.1.9' },
      { ...baseConfig.fieldMapping, utmCampaign: 'my_campaign', fbp: 'pixel_cookie' },
    );
    expect(call.attribution.utmCampaign).toBe('camp-mapped');
    expect(call.attribution.fbp).toBe('fb.1.1.9');
  });

  it('falls back to the raw payload keys', async () => {
    const call = await run({
      ...buyerBody, fbc: 'fb.1.5.abc', fbp: 'fb.1.5.def', fbclid: 'click1',
      utm_source: 'meta', utm_medium: 'paid', utm_campaign: '120247881731110375', utm_term: '120247881731110376', utm_content: '120247881731110377',
      client_ip: '41.66.1.2', client_user_agent: 'Mozilla/5.0 buyer', event_source_url: 'https://shop.example.com/p',
    });
    expect(call.attribution).toEqual({
      fbc: 'fb.1.5.abc', fbp: 'fb.1.5.def', fbclid: 'click1',
      utmSource: 'meta', utmMedium: 'paid', utmCampaign: '120247881731110375', utmTerm: '120247881731110376', utmContent: '120247881731110377',
      clientIp: '41.66.1.2', clientUserAgent: 'Mozilla/5.0 buyer', eventSourceUrl: 'https://shop.example.com/p',
    });
  });

  it('saves the webhook config id on the order', async () => {
    const call = await run(buyerBody);
    expect(call.webhook.webhookConfigId).toBe(42);
  });

  it("never uses the HTTP request's own IP or user agent", async () => {
    const call = await run(buyerBody, baseConfig.fieldMapping, {
      'x-forwarded-for': '203.0.113.9', 'x-real-ip': '203.0.113.9', 'user-agent': 'WooCommerce/9.0 sender',
    });
    expect(call.attribution.clientIp).toBeUndefined();
    expect(call.attribution.clientUserAgent).toBeUndefined();
    expect(JSON.stringify(call.attribution)).not.toContain('203.0.113.9');
    expect(JSON.stringify(call.attribution)).not.toContain('WooCommerce');
  });

  it('keeps mapped attribution keys out of the notes', async () => {
    const call = await run(
      { ...buyerBody, camp: 'c1', ip: '41.66.1.2', agent: 'UA', page: 'https://x.com/p', note_extra: 'keep me' },
      { ...baseConfig.fieldMapping, utmCampaign: 'camp', clientIp: 'ip', clientUserAgent: 'agent', eventSourceUrl: 'page', buyerNote: 'note_extra' },
    );
    expect(call.notes).toBe('buyerNote: keep me');
    expect(call.attribution).toMatchObject({ utmCampaign: 'c1', clientIp: '41.66.1.2', clientUserAgent: 'UA', eventSourceUrl: 'https://x.com/p' });
  });
});

describe('WebhookService API-key /import with a configured product', () => {
  const webhookService = new WebhookService();
  const product = { id: 5, name: 'Magic Groove', price: 225 };
  const config = {
    id: 9, tenantId: 'tenant-1', name: 'Store', apiKey: 'key-1', isActive: true,
    productId: 5, product,
    fieldMapping: { customerPhone: 'customer_phone', deliveryAddress: 'address', quantity: 'package' } as Record<string, string>,
  };
  const body = { customer_phone: '+233200000001', address: '1 Main St', package: 'BUY THREE SETS - GH₵675' };
  const call = (apiKey = 'key-1') => webhookService.processWebhook({
    apiKey, body, headers: {}, endpoint: '/import', method: 'POST',
  } as any);

  beforeEach(() => {
    (orderService.createOrder as any).mockResolvedValue({ id: 1 });
    prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
    prismaMock.webhookLog.update.mockResolvedValue({} as any);
    prismaMock.customer.findMany.mockResolvedValue([{ id: 7, phoneNumber: '+233200000001' } as any]);
    prismaMock.order.count.mockResolvedValue(0);
  });

  it('loads the config with its product and builds the total from the package', async () => {
    prismaMock.webhookConfig.findFirst.mockResolvedValue(config as any);

    const result = await call();

    expect(result.results.failed).toBe(0);
    expect((prismaMock.webhookConfig.findFirst.mock.calls[0][0] as any).include).toEqual({ product: true });
    const order = (orderService.createOrder as any).mock.calls[0][0];
    expect(Number(order.totalAmount)).toBe(675);
    expect(order.orderItems?.[0]?.quantity ?? 3).toBe(3);
  });

  it('gives the same order total as the unique-URL path for the same config and body', async () => {
    prismaMock.webhookConfig.findFirst.mockResolvedValue(config as any);
    prismaMock.webhookConfig.findUnique.mockResolvedValue(config as any);

    await call();
    await webhookService.processWebhookByUniqueUrl({ uniqueUrl: 'u', body, headers: {}, endpoint: '/import/u', method: 'POST' } as any);

    const [a, b] = (orderService.createOrder as any).mock.calls.map((c: any[]) => c[0]);
    expect(Number(a.totalAmount)).toBe(Number(b.totalAmount));
    expect(a.orderItems).toEqual(b.orderItems);
  });

  it('wrong key is 401', async () => {
    prismaMock.webhookConfig.findFirst.mockResolvedValue(null);
    await expect(call('bad')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('unknown unique URL is 404', async () => {
    prismaMock.webhookConfig.findUnique.mockResolvedValue(null);
    await expect(
      webhookService.processWebhookByUniqueUrl({ uniqueUrl: 'nope', body, headers: {}, endpoint: '/x', method: 'POST' } as any)
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('WebhookService add-on item lines (webhook addonItems mapping)', () => {
  const webhookService = new WebhookService();
  const mainProduct = { id: 5, name: 'Magic Groove', sku: 'MG-1', price: 225 };
  const catalogue = [
    { id: 11, sku: 'ADD-KIDS', tenantId: 'tenant-1' },
    { id: 12, sku: 'ADD-PEN', tenantId: 'tenant-1' },
    { id: 99, sku: 'OTHER-TENANT', tenantId: 'tenant-2' },
  ];
  const baseMapping = { customerPhone: 'customer_phone', deliveryAddress: 'address', package: 'package', totalAmount: 'amount' } as Record<string, string>;
  const config = (fieldMapping: Record<string, string>) => ({
    id: 9, tenantId: 'tenant-1', name: 'Bot', apiKey: 'key-1', isActive: true,
    productId: 5, product: mainProduct, fieldMapping,
  });
  const addons = [
    { sku: 'ADD-KIDS', quantity: 1, unitPrice: 90 },
    { sku: 'ADD-PEN', quantity: 2, unitPrice: 15.5 },
  ];
  const body = (extra: Record<string, unknown> = {}) => ({
    customer_phone: '+233200000001', address: '1 Main St', package: 'BUY ONE SET - GH₵225', amount: 345, ...extra,
  });

  const run = async (fieldMapping: Record<string, string>, payload: Record<string, unknown>) => {
    (orderService.createOrder as any).mockResolvedValue({ id: 1 });
    prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
    prismaMock.webhookLog.update.mockResolvedValue({} as any);
    prismaMock.webhookConfig.findFirst.mockResolvedValue(config(fieldMapping) as any);
    prismaMock.customer.findMany.mockResolvedValue([{ id: 7, phoneNumber: '+233200000001' } as any]);
    prismaMock.order.count.mockResolvedValue(0);
    prismaMock.order.findMany.mockResolvedValue([] as any);
    // Emulates the tenant scope: a SKU only matches inside the tenant named in the query
    prismaMock.product.findFirst.mockImplementation(((args: any) => {
      const sku = args?.where?.sku?.equals ?? args?.where?.OR?.[1]?.sku?.equals;
      const found = catalogue.find((p) => p.sku.toLowerCase() === String(sku).toLowerCase() && p.tenantId === args?.where?.tenantId);
      return Promise.resolve(found ?? null);
    }) as any);
    const result = await webhookService.processWebhook({
      apiKey: 'key-1', body: payload, headers: {}, endpoint: '/import', method: 'POST',
    } as any);
    return { result, order: (orderService.createOrder as any).mock.calls[0]?.[0] };
  };

  it('adds one item line per add-on and keeps the mapped total', async () => {
    const { result, order } = await run({ ...baseMapping, addonItems: 'addons' }, body({ addons }));
    expect(result.results.failed).toBe(0);
    expect(order.orderItems).toHaveLength(3);
    expect(order.orderItems.slice(1).map((i: any) => [i.productId, i.quantity, Number(i.unitPrice)])).toEqual([[11, 1, 90], [12, 2, 15.5]]);
    expect(order.orderItems.slice(1).every((i: any) => i.itemType === 'upsell')).toBe(true);
    expect(order.orderItems[0].itemType).toBeUndefined();
    expect(Number(order.totalAmount)).toBe(345);
    expect(order.notes ?? '').not.toContain('Add-on not matched');
  });

  it('adds the add-on lines to subtotal and total when no totalAmount is mapped', async () => {
    const { mapping } = { mapping: { ...baseMapping, addonItems: 'addons' } };
    delete (mapping as any).totalAmount;
    const { order } = await run(mapping, body({ addons }));
    expect(Number(order.subtotal)).toBe(225 + 90 + 31);
    expect(Number(order.totalAmount)).toBe(225 + 90 + 31);
  });

  it('without the addonItems mapping the order is exactly as before (one item, addons key ignored)', async () => {
    const { order } = await run(baseMapping, body({ addons }));
    expect(order.orderItems).toHaveLength(1);
    expect(order.orderItems[0].productId).toBe(5);
    expect(order.notes).toBe('Package: BUY ONE SET - GH₵225');
    expect(Number(order.totalAmount)).toBe(345);
    expect(prismaMock.product.findFirst).not.toHaveBeenCalled();
  });

  it('skips an unknown SKU, notes it, and still creates the order', async () => {
    const { result, order } = await run({ ...baseMapping, addonItems: 'addons' }, body({
      addons: [addons[0], { sku: 'NOPE-1', quantity: 1, unitPrice: 10 }],
    }));
    expect(result.results.failed).toBe(0);
    expect(order.orderItems).toHaveLength(2);
    expect(order.notes).toContain('Add-on not matched: NOPE-1');
  });

  it('does not match a SKU that belongs to another tenant', async () => {
    const { order } = await run({ ...baseMapping, addonItems: 'addons' }, body({
      addons: [{ sku: 'OTHER-TENANT', quantity: 1, unitPrice: 10 }],
    }));
    expect(order.orderItems).toHaveLength(1);
    expect(order.notes).toContain('Add-on not matched: OTHER-TENANT');
  });

  it('skips invalid entries (no sku, quantity below 1, bad price) with a note', async () => {
    const { result, order } = await run({ ...baseMapping, addonItems: 'addons' }, body({
      addons: [{ quantity: 1, unitPrice: 5 }, { sku: 'ADD-KIDS', quantity: 0, unitPrice: 5 }, { sku: 'ADD-PEN', quantity: 1, unitPrice: 'abc' }],
    }));
    expect(result.results.failed).toBe(0);
    expect(order.orderItems).toHaveLength(1);
    expect(order.notes).toContain('Add-on not matched: ADD-KIDS');
    expect(order.notes).toContain('Add-on not matched: ADD-PEN');
  });

  it('accepts addons as a JSON string', async () => {
    const { order } = await run({ ...baseMapping, addonItems: 'addons' }, body({ addons: JSON.stringify(addons) }));
    expect(order.orderItems).toHaveLength(3);
  });

  it('adds no add-on lines when the payload has more than 20 add-ons', async () => {
    const many = Array.from({ length: 21 }, () => addons[0]);
    const { result, order } = await run({ ...baseMapping, addonItems: 'addons' }, body({ addons: many }));
    expect(result.results.failed).toBe(0);
    expect(order.orderItems).toHaveLength(1);
    expect(order.notes).toContain('Add-on not matched: 21 add-on(s) not added');
  });

  it('notes a JSON string that is not a list', async () => {
    const { order } = await run({ ...baseMapping, addonItems: 'addons' }, body({ addons: '42' }));
    expect(order.orderItems).toHaveLength(1);
    expect(order.notes).toContain('Add-on not matched: add-ons could not be read');
  });

  it('still skips a repeated external order id', async () => {
    prismaMock.order.findMany.mockResolvedValue([{ externalOrderId: 'ext-1' }] as any);
    prismaMock.webhookLog.create.mockResolvedValue({ id: 'log-1' } as any);
    prismaMock.webhookLog.update.mockResolvedValue({} as any);
    prismaMock.webhookConfig.findFirst.mockResolvedValue(config({ ...baseMapping, addonItems: 'addons', externalOrderId: 'order_id' }) as any);
    prismaMock.customer.findMany.mockResolvedValue([{ id: 7, phoneNumber: '+233200000001' } as any]);
    prismaMock.product.findFirst.mockResolvedValue(catalogue[0] as any);
    const result = await webhookService.processWebhook({
      apiKey: 'key-1', body: body({ addons, order_id: 'ext-1' }), headers: {}, endpoint: '/import', method: 'POST',
    } as any);
    expect(result.results.skipped).toBe(1);
    expect(orderService.createOrder).not.toHaveBeenCalled();
  });
});
