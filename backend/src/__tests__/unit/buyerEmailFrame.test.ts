import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { prismaMock } from '../mocks/prisma.mock';
import { tenantStorage } from '../../utils/tenantContext';

// Only the config lookup is controlled; the rule under test is "own email config -> no frame".
jest.mock('../../services/messaging/providers/emailProvider', () => ({
  __esModule: true,
  getDbEmailConfig: jest.fn(),
  clearEmailConfigCache: jest.fn(),
  emailProvider: { send: jest.fn() },
}));
jest.mock('../../services/messaging/messageSender', () => ({ __esModule: true, messageSender: { send: jest.fn() } }));
jest.mock('../../services/whatsappService', () => ({ __esModule: true, whatsappService: { sendText: jest.fn() } }));
jest.mock('../../services/unsubscribeService', () => ({
  __esModule: true,
  ensureUnsubscribeToken: jest.fn(),
  buildUnsubscribeUrl: jest.fn(),
  applyUnsubscribe: jest.fn(),
}));

import { getDbEmailConfig, emailProvider } from '../../services/messaging/providers/emailProvider';
import { messageSender } from '../../services/messaging/messageSender';
import { ensureUnsubscribeToken, buildUnsubscribeUrl, applyUnsubscribe } from '../../services/unsubscribeService';
import { sendWorkflowEmail } from '../../services/emailService';
import { processCampaignRecipient } from '../../queues/emailCampaignQueue';
import { digitalDeliveryService } from '../../services/digitalDeliveryService';

const OWN = { provider: 'resend', apiKey: 'k', fromEmail: 'a@b.test', fromName: 'S' };
const inTenant = <T>(fn: () => Promise<T>) => tenantStorage.run({ tenantId: 'tenant-a' }, fn);
const setConfig = (v: unknown) => (getDbEmailConfig as any).mockResolvedValue(v);

beforeEach(() => {
  (prismaMock.tenant.findUnique as any).mockResolvedValue({ name: 'Spur Shop', logo: null, currency: 'GHS' });
  (messageSender.send as any).mockResolvedValue({ sent: true, skipped: false, messageLogId: 1 });
  (emailProvider.send as any).mockResolvedValue({ accepted: true });
  (ensureUnsubscribeToken as any).mockResolvedValue('tok');
  (buildUnsubscribeUrl as any).mockReturnValue('https://api.test/unsubscribe/tok');
  (applyUnsubscribe as any).mockImplementation((html: string) => ({ html: `${html}<!--footer-->`, headers: { 'List-Unsubscribe': '<u>' } }));
  (prismaMock.messageLog.findFirst as any).mockResolvedValue(null);
  (prismaMock.messageLog.create as any).mockResolvedValue({ id: 100 });
  (prismaMock.messageLog.update as any).mockResolvedValue({});
  (prismaMock.messageLog.count as any).mockResolvedValue(0);
  (prismaMock.emailCampaign.update as any).mockResolvedValue({});
});

describe('workflow email frame', () => {
  const order = { id: 42, totalAmount: 240, customer: { id: 7, firstName: 'Ama', lastName: 'B', email: 'ama@x.test', emailOptOut: false } };
  const run = () => inTenant(() => sendWorkflowEmail({ subject: 'Hi', body: '<p>Order in</p>' }, { orderId: 42 }));
  beforeEach(() => (prismaMock.order.findUnique as any).mockResolvedValue(order));

  it('wraps when the store has no email config', async () => {
    setConfig(null);
    await run();
    const arg = (messageSender.send as any).mock.calls[0][0];
    expect(arg.body).toContain('You got this email because you ordered from Spur Shop.');
    expect(arg.body).toContain('<p>Order in</p>');
    expect(arg.text).toContain('Sent with CodAdmin');
    expect(arg.body.match(/Unsubscribe/g)).toHaveLength(1);
    expect(arg.body).not.toContain('<!--footer-->');
    expect(arg.text).toContain('Unsubscribe: https://api.test/unsubscribe/tok');
    expect(arg.sendAs).toBe('platform');
  });

  it('sends as before when the store has its own email config', async () => {
    setConfig(OWN);
    await run();
    const arg = (messageSender.send as any).mock.calls[0][0];
    expect(arg.body).toBe('<p>Order in</p><!--footer-->');
    expect(arg.text).toBeUndefined();
  });
});

describe('campaign email frame', () => {
  const campaign = { id: 1, title: 'T', subject: 'S', body: '<p>Hello</p>' };
  const customer = { id: 7, firstName: 'Ama', lastName: 'B', email: 'ama@x.test', emailOptOut: false };
  beforeEach(() => {
    (prismaMock.emailCampaign.findUnique as any).mockResolvedValue(campaign);
    (prismaMock.customer.findUnique as any).mockResolvedValue(customer);
  });
  const run = () => processCampaignRecipient({ campaignId: 1, customerId: 7, tenantId: 'tenant-a', storeName: 'Spur Shop' });

  it('wraps with one Unsubscribe link in the footer and keeps the headers', async () => {
    setConfig(null);
    await run();
    const sent = (emailProvider.send as any).mock.calls[0][0];
    expect(sent.body).toContain('because you bought from Spur Shop.');
    expect(sent.body.match(/Unsubscribe/g)).toHaveLength(1);
    expect(sent.body).not.toContain('<!--footer-->');
    expect(sent.headers).toEqual({ 'List-Unsubscribe': '<u>' });
    expect(sent.text).toContain('Unsubscribe: https://api.test/unsubscribe/tok');
  });

  it('sends as before when the store has its own email config', async () => {
    setConfig(OWN);
    await run();
    const sent = (emailProvider.send as any).mock.calls[0][0];
    expect(sent.body).toBe('<p>Hello</p><!--footer-->');
    expect(sent.headers).toEqual({ 'List-Unsubscribe': '<u>' });
  });
});

describe('digital delivery email frame', () => {
  const order = {
    id: 5, customerId: 7,
    customer: { firstName: 'Ama', email: 'ama@x.test', phoneNumber: '+233' },
    orderItems: [{ product: { productType: 'digital', name: 'Study <Guide>', downloadLinkExpiryHours: 48, maxDownloads: 3 } }],
  };
  const run = () => inTenant(() => digitalDeliveryService.sendDownloadLinks(5, 'tkn', order));

  it('uses the store layout when the store has no email config', async () => {
    setConfig(null);
    await run();
    const sent = (emailProvider.send as any).mock.calls[0][0];
    expect(sent.body).toContain('Your download is ready');
    expect(sent.body).toContain('Study &lt;Guide&gt;');
    expect(sent.body).toContain('This link expires in 48 hours. You can download the file up to 3 times.');
    expect(sent.body).toContain('Thanks,<br><b>Spur Shop</b>');
    expect(sent.body).toContain('because you bought from Spur Shop.');
    expect(sent.body).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(sent.text).toContain('Sent with CodAdmin');
  });

  it('sends the same content with no frame when the store has its own email config', async () => {
    setConfig(OWN);
    await run();
    const sent = (emailProvider.send as any).mock.calls[0][0];
    expect(sent.body).toContain('Your download is ready');
    expect(sent.body).toContain('Thanks,<br><b>Spur Shop</b>');
    expect(sent.body).not.toContain('Sent with');
    expect(sent.body).not.toContain('<html');
  });
});
