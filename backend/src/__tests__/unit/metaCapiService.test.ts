import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { createHash } from 'crypto';

jest.mock('../../utils/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

import { prismaMock } from '../mocks/prisma.mock';
import { metaCapiService, normalizePhone, buildUserData, resolveMetaConfig } from '../../services/metaCapiService';
import logger from '../../utils/logger';
import { formatOrderNumber } from '../../utils/orderNumber';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

const capiForm = {
  productId: 7,
  currency: 'GHS',
  country: 'Ghana',
  pixelConfig: { facebookPixelId: '1234567890' },
  metaCapiAccessToken: 'token-abc', // plaintext (no PROVIDER_ENCRYPTION_KEY in tests)
  metaCapiTestEventCode: 'TEST99',
};

// The order now carries the form nested via the latest formSubmission.
const orderWith = (form: any, overrides: Record<string, unknown> = {}) => ({
  id: 42,
  totalAmount: 250,
  paymentReference: 'ref_xyz',
  capiEventFired: false,
  customerId: 11,
  customer: { email: 'Ama@X.com', phoneNumber: '024 123 4567', firstName: 'Ama', lastName: 'Owusu', state: 'Greater Accra', area: 'Accra' },
  formSubmissions: form ? [{ form }] : [],
  ...overrides,
});

describe('metaCapiService.fireCapiPurchaseEvent (MAN-59)', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => ({ ok: true, text: async () => '' })) as any;
    (global as any).fetch = fetchMock;
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith(capiForm));
    (prismaMock.order.update as any).mockResolvedValue({});
  });

  it('POSTs a hashed Purchase event and marks the order fired', async () => {
    await metaCapiService.fireCapiPurchaseEvent(42);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toContain('/1234567890/events');
    expect(url).toContain('access_token=token-abc');

    const body = JSON.parse(opts.body);
    const event = body.data[0];
    expect(event.event_name).toBe('Purchase');
    expect(event.event_id).toBe('ref_xyz'); // reference wins over orderId for dedup
    expect(event.custom_data).toMatchObject({ value: 250, currency: 'GHS', content_ids: [7], content_type: 'product' });
    // PII hashed SHA-256 over normalized values.
    expect(event.user_data.em).toBe(sha('ama@x.com'));
    expect(event.user_data.ph).toBe(sha('233241234567')); // local 0-prefixed number → E.164
    expect(event.user_data.fn).toBe(sha('ama'));
    expect(event.user_data.country).toBe(sha('gh')); // Ghana → ISO
    expect(body.test_event_code).toBe('TEST99');

    expect(prismaMock.order.update).toHaveBeenCalledWith({ where: { id: 42 }, data: { capiEventFired: true } });
  });

  it('sends event_source_url when the order has one', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(
      orderWith(capiForm, { eventSourceUrl: 'https://shop.example.com/checkout/p?x=1' }),
    );
    await metaCapiService.fireCapiPurchaseEvent(42);
    const event = JSON.parse((fetchMock.mock.calls[0] as any)[1].body).data[0];
    expect(event.event_source_url).toBe('https://shop.example.com/checkout/p?x=1');
  });

  it('sends no event_source_url key when the order has none', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith(capiForm, { eventSourceUrl: null }));
    await metaCapiService.fireCapiPurchaseEvent(42);
    const event = JSON.parse((fetchMock.mock.calls[0] as any)[1].body).data[0];
    expect(event).not.toHaveProperty('event_source_url');
  });

  it('sends the order IP and user agent columns first', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue({
      ...orderWith(capiForm, { clientIp: '203.0.113.7', clientUserAgent: 'OrderUA/1' }),
      formSubmissions: [{ form: capiForm, ipAddress: '198.51.100.1', userAgent: 'SubmissionUA/1' }],
    });
    await metaCapiService.fireCapiPurchaseEvent(42);
    const event = JSON.parse((fetchMock.mock.calls[0] as any)[1].body).data[0];
    expect(event.user_data.client_ip_address).toBe('203.0.113.7');
    expect(event.user_data.client_user_agent).toBe('OrderUA/1');
  });

  it('falls back to the form submission IP and user agent when the order columns are null', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue({
      ...orderWith(capiForm, { clientIp: null, clientUserAgent: null }),
      formSubmissions: [{ form: capiForm, ipAddress: '198.51.100.1', userAgent: 'SubmissionUA/1' }],
    });
    await metaCapiService.fireCapiPurchaseEvent(42);
    const event = JSON.parse((fetchMock.mock.calls[0] as any)[1].body).data[0];
    expect(event.user_data.client_ip_address).toBe('198.51.100.1');
    expect(event.user_data.client_user_agent).toBe('SubmissionUA/1');
  });

  it('skips with a log line when the pixel id is not digits only (no token in the log)', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith({ ...capiForm, pixelConfig: { facebookPixelId: 'abc/../x' } }));
    await metaCapiService.fireCapiPurchaseEvent(42);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.order.update).not.toHaveBeenCalled();
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain('token-abc');
  });

  it('still sends when an old form holds the pixel id as a JSON number', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith({ ...capiForm, pixelConfig: { facebookPixelId: 1234567890 } }));
    await metaCapiService.fireCapiPurchaseEvent(42);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as any)[0])).toContain('/1234567890/events');
  });

  it('is idempotent — skips when the order already fired', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith(capiForm, { capiEventFired: true }));

    await metaCapiService.fireCapiPurchaseEvent(42);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.order.update).not.toHaveBeenCalled();
  });

  it('no-ops when the form has no CAPI token configured', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(
      orderWith({ ...capiForm, metaCapiAccessToken: null }),
    );

    await metaCapiService.fireCapiPurchaseEvent(42);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to orderId for event_id when there is no payment reference', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith(capiForm, { paymentReference: null }));

    await metaCapiService.fireCapiPurchaseEvent(42);

    const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(body.data[0].event_id).toBe('42');
  });

  it('keeps the raw numeric order id as event_id; the #<id> display number never reaches Meta (F-300)', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(orderWith(capiForm, { paymentReference: null }));

    await metaCapiService.fireCapiPurchaseEvent(42);

    const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(formatOrderNumber(42)).toBe('#42');
    expect(body.data[0].event_id).toBe('42');
    expect(JSON.stringify(body)).not.toContain('#42');
  });

  it('does not mark fired when Meta rejects the event (so it can retry)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'bad token' } as any);

    await metaCapiService.fireCapiPurchaseEvent(42);

    expect(prismaMock.order.update).not.toHaveBeenCalled();
  });

  it('never throws — a fetch error is swallowed', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    await expect(metaCapiService.fireCapiPurchaseEvent(42)).resolves.toBeUndefined();
    expect(prismaMock.order.update).not.toHaveBeenCalled();
  });

  it('sends fbp/fbc + client ip/ua un-hashed as match keys when present', async () => {
    (prismaMock.order.findUnique as any).mockResolvedValue(
      orderWith(capiForm, {
        fbp: 'fb.1.123.abc',
        fbc: 'fb.1.123.CLICKID',
        formSubmissions: [{ form: capiForm, ipAddress: '10.0.0.9', userAgent: 'Mozilla/5.0 (Linux)' }],
      }),
    );

    await metaCapiService.fireCapiPurchaseEvent(42);

    const event = JSON.parse((fetchMock.mock.calls[0] as any)[1].body).data[0];
    // Raw (not SHA-256'd) — Meta requires fbp/fbc/ip/ua un-hashed.
    expect(event.user_data.fbp).toBe('fb.1.123.abc');
    expect(event.user_data.fbc).toBe('fb.1.123.CLICKID');
    expect(event.user_data.client_ip_address).toBe('10.0.0.9');
    expect(event.user_data.client_user_agent).toBe('Mozilla/5.0 (Linux)');
  });
});

describe('metaCapiService.fireCapiInitiateCheckoutEvent', () => {
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => ({ ok: true, text: async () => '' })) as any;
    (global as any).fetch = fetchMock;
    (prismaMock.checkoutForm.findFirst as any).mockResolvedValue(capiForm);
  });

  const fire = () =>
    metaCapiService.fireCapiInitiateCheckoutEvent({
      slug: 'dictamni',
      eventId: 'evt-123',
      fbp: 'fb.1.9.p',
      fbc: 'fb.1.9.c',
      eventSourceUrl: 'https://shop.example/checkout/dictamni',
      clientIpAddress: '10.0.0.9',
      clientUserAgent: 'UA/1',
    });

  it('POSTs an InitiateCheckout event with the shared eventId and raw match keys', async () => {
    await fire();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toContain('/1234567890/events');
    const event = JSON.parse(opts.body).data[0];
    expect(event.event_name).toBe('InitiateCheckout');
    expect(event.event_id).toBe('evt-123'); // shared with browser pixel for dedup
    expect(event.event_source_url).toBe('https://shop.example/checkout/dictamni');
    expect(event.user_data).toMatchObject({
      fbp: 'fb.1.9.p',
      fbc: 'fb.1.9.c',
      client_ip_address: '10.0.0.9',
      client_user_agent: 'UA/1',
    });
    // No PII / no value at initiate-checkout time.
    expect(event.user_data.em).toBeUndefined();
    expect(event.custom_data).toMatchObject({ currency: 'GHS', content_ids: [7], content_type: 'product' });
    expect(JSON.parse(opts.body).test_event_code).toBe('TEST99');
  });

  it('no-ops when the form has no CAPI token configured', async () => {
    (prismaMock.checkoutForm.findFirst as any).mockResolvedValue({ ...capiForm, metaCapiAccessToken: null });
    await fire();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no-ops when the form is not found', async () => {
    (prismaMock.checkoutForm.findFirst as any).mockResolvedValue(null);
    await fire();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips with a log line when the pixel id is not digits only (no token in the log)', async () => {
    (prismaMock.checkoutForm.findFirst as any).mockResolvedValue({ ...capiForm, pixelConfig: { facebookPixelId: '123/../me' } });
    await fire();
    expect(fetchMock).not.toHaveBeenCalled();
    const warn = (logger.warn as jest.Mock).mock.calls;
    expect(warn.length).toBeGreaterThan(0);
    expect(JSON.stringify(warn)).not.toContain('token-abc');
  });

  it('skips the event when no match keys are available (would be rejected)', async () => {
    await metaCapiService.fireCapiInitiateCheckoutEvent({ slug: 'dictamni', eventId: 'e' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws — a fetch error is swallowed', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await expect(fire()).resolves.toBeUndefined();
  });
});

describe('normalizePhone', () => {
  it.each([
    ['0244123456', 'Ghana', '233244123456'],
    ['244123456', 'Ghana', '233244123456'],
    ['233244123456', 'Ghana', '233244123456'],
    ['+233 24 412 3456', 'Ghana', '233244123456'],
    ['08031234567', 'Nigeria', '2348031234567'],
    ['8031234567', 'Nigeria', '2348031234567'],
    ['2348031234567', 'Nigeria', '2348031234567'],
    ['+234 803 123 4567', ' nigeria ', '2348031234567'],
    ['0244123456', 'GHANA', '233244123456'],
    ['0712345678', 'Kenya', '254712345678'],
    ['0712 345 678', 'KE', '254712345678'],
    ['11912345678', 'Brazil', '5511912345678'],
    ['+254 712 345 678', 'Ghana', '254712345678'],
  ])('%s (%s) -> %s', (phone, country, expected) => {
    expect(normalizePhone(phone, country)).toBe(expected);
  });

  it.each([
    ['0712345678', 'Atlantis'],
    ['0244123456', ''],
    ['12345', 'Ghana'],
    ['02441234567', 'Ghana'],
    ['', 'Ghana'],
  ])('%s (%s) -> undefined', (phone, country) => {
    expect(normalizePhone(phone, country)).toBeUndefined();
  });

  it('returns undefined for a null phone', () => {
    expect(normalizePhone(null, 'Ghana')).toBeUndefined();
  });
});

describe('buildUserData', () => {
  it('hashes PII (phone as E.164) and external_id, keeps fbp/fbc/ip/ua raw, drops empty keys', () => {
    const ud = buildUserData({
      customer: { email: 'Ama@X.com', phoneNumber: '0244123456', firstName: 'Ama', lastName: 'Owusu', state: 'Greater Accra', area: 'Accra' },
      fbp: 'fb.1.1.p',
      fbc: ' ',
      clientIp: '10.0.0.9',
      clientUserAgent: 'UA/1',
      country: 'Ghana',
      externalId: 11,
    });
    expect(ud.ph).toBe(sha('233244123456'));
    expect(ud.em).toBe(sha('ama@x.com'));
    expect(ud.ct).toBe(sha('accra'));
    expect(ud.country).toBe(sha('gh'));
    expect(ud.external_id).toBe(sha('11'));
    expect(ud.fbp).toBe('fb.1.1.p');
    expect(ud.client_ip_address).toBe('10.0.0.9');
    expect('fbc' in ud).toBe(false);
  });

  it('hashes a Kenya phone too: any country works, no table per country', () => {
    const ud = buildUserData({ customer: { email: 'a@b.com', phoneNumber: '0712345678' }, country: 'Kenya' });
    expect(ud.ph).toBe(sha('254712345678'));
    expect(ud.country).toBe(sha('ke'));
  });

  it('sends no ph for a country it cannot read, but other keys still go', () => {
    const ud = buildUserData({ customer: { email: 'a@b.com', phoneNumber: '0712345678' }, country: 'Atlantis' });
    expect('ph' in ud).toBe(false);
    expect(ud.em).toBe(sha('a@b.com'));
  });

  it('omits external_id when none is given', () => {
    expect('external_id' in buildUserData({ customer: { email: 'a@b.com' } })).toBe(false);
  });
});

describe('metaCapiService.resolveMetaConfig', () => {
  const trackingForm = { ...capiForm, id: 9, productId: 3, currency: 'NGN', country: 'Nigeria', pixelConfig: { facebookPixelId: '5551234567' } };
  const submissionForm = { ...capiForm, id: 5 };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const mockOrder = (o: unknown) => (prismaMock.order.findUnique as any).mockResolvedValue(o);

  it('uses the form of the latest submission', async () => {
    mockOrder({ formSubmissions: [{ form: submissionForm }], webhookConfig: { trackingForm } });

    await expect(resolveMetaConfig(42)).resolves.toEqual({
      formId: 5,
      pixelId: '1234567890',
      accessToken: 'token-abc',
      testEventCode: 'TEST99',
      country: 'Ghana',
      currency: 'GHS',
      productId: 7,
    });
    const arg = (prismaMock.order.findUnique as any).mock.calls[0][0];
    expect(arg.where).toEqual({ id: 42 });
    expect(arg.select.formSubmissions).toMatchObject({ orderBy: { createdAt: 'desc' }, take: 1 });
  });

  it("falls back to the webhook config's tracking form when there is no submission", async () => {
    mockOrder({ formSubmissions: [], webhookConfig: { trackingForm } });

    await expect(resolveMetaConfig(42)).resolves.toMatchObject({ formId: 9, pixelId: '5551234567', country: 'Nigeria', currency: 'NGN', productId: 3 });
  });

  it('returns null for a webhook order whose config has no tracking form', async () => {
    mockOrder({ formSubmissions: [], webhookConfig: { trackingForm: null } });
    await expect(resolveMetaConfig(42)).resolves.toBeNull();
  });

  it('returns null when the order has no submission and no webhook config', async () => {
    mockOrder({ formSubmissions: [], webhookConfig: null });
    await expect(resolveMetaConfig(42)).resolves.toBeNull();
  });

  it('returns null when the order does not exist', async () => {
    mockOrder(null);
    await expect(resolveMetaConfig(42)).resolves.toBeNull();
  });

  it('returns null when the form has no CAPI token', async () => {
    mockOrder({ formSubmissions: [{ form: { ...submissionForm, metaCapiAccessToken: null } }], webhookConfig: null });
    await expect(resolveMetaConfig(42)).resolves.toBeNull();
  });

  it('returns null when the form has no pixel id', async () => {
    mockOrder({ formSubmissions: [], webhookConfig: { trackingForm: { ...trackingForm, pixelConfig: {} } } });
    await expect(resolveMetaConfig(42)).resolves.toBeNull();
  });
});

describe('Purchase for a webhook order (no submission)', () => {
  it('sends through the webhook tracking form, with the form country phone rule and external_id', async () => {
    const fetchMock = jest.fn(async () => ({ ok: true, text: async () => '' })) as any;
    (global as any).fetch = fetchMock;
    (prismaMock.order.update as any).mockResolvedValue({});
    (prismaMock.order.findUnique as any).mockResolvedValue({
      ...orderWith(null),
      customer: { email: null, phoneNumber: '08031234567', firstName: 'Ngozi', lastName: null, state: 'Lagos', area: null },
      webhookConfig: { trackingForm: { ...capiForm, id: 9, country: 'Nigeria', currency: 'NGN' } },
    });

    await metaCapiService.fireCapiPurchaseEvent(42);

    const event = JSON.parse((fetchMock.mock.calls[0] as any)[1].body).data[0];
    expect(event.user_data.ph).toBe(sha('2348031234567'));
    expect(event.user_data.external_id).toBe(sha('11'));
    expect(event.custom_data.currency).toBe('NGN');
  });
});
