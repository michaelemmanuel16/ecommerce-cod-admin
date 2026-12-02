/**
 * M8b-T07 (COD-202): the CAPI event sender against the test DB. Meta is never called: global fetch is mocked.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, jest } from '@jest/globals';
import '../mocks/logger.mock';
import logger from '../../utils/logger';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { sendPendingCapiEvents, backoffMs } from '../../services/metaCapiEventSender';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';

const SUFFIX = Date.now();
const TOKEN_A = `EAAtokenAAAA${SUFFIX}secret`;
const TOKEN_B = `EAAtokenBBBB${SUFFIX}secret`;
const TOKEN_C = `plainTokenCCCC${SUFFIX}secret`; // no EAA prefix: only the sender's own replace removes it
let tenantId: string;
let productId: number;
let customerId: number;
let formA: number;
let formB: number;
let formC: number;
let fetchMock: jest.SpiedFunction<typeof fetch>;

const inTenant = <T>(fn: () => Promise<T>) => runInTenant(tenantId, fn);
const run = (now: Date = new Date()) => inTenant(() => sendPendingCapiEvents(tenantId, now));
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const okReply = () => reply(200, { events_received: 1, fbtrace_id: 'TRACE_OK' });
const bodyOf = (call: number) => JSON.parse((fetchMock.mock.calls[call][1] as any).body);
const urlOf = (call: number) => String(fetchMock.mock.calls[call][0]);

/** An order with a checkout submission on `form` (null: no form, so no Meta config), and one outbox row. */
async function mkRow(opts: {
  form?: number | null; eventName?: 'OrderConfirmed' | 'OrderDelivered'; eventTime?: Date; deletedAt?: Date | null;
  clientUserAgent?: string | null; eventSourceUrl?: string | null; clientIp?: string | null;
  submission?: { ipAddress?: string; userAgent?: string };
} = {}) {
  const { form = formA, eventName = 'OrderConfirmed', eventTime = new Date(Date.now() - 60_000), deletedAt = null } = opts;
  const order = await prismaBase.order.create({
    data: {
      customerId, status: 'confirmed', subtotal: 120, totalAmount: 120.5, codAmount: 120.5, tenantId, deletedAt,
      attributionQuality: 'full', fbp: 'fb.1.1.2', fbc: 'fb.1.1.click',
      clientIp: opts.clientIp ?? null, clientUserAgent: opts.clientUserAgent ?? null, eventSourceUrl: opts.eventSourceUrl ?? null,
    } as any,
  });
  if (form) {
    await prismaBase.formSubmission.create({
      data: { tenantId, formId: form, orderId: order.id, formData: {}, selectedPackage: {}, totalAmount: 120.5, ...opts.submission },
    });
  }
  const row = await prismaBase.metaCapiEvent.create({
    data: { tenantId, orderId: order.id, eventName, eventId: `order-${order.id}-${eventName}`, eventTime },
  });
  return { orderId: order.id, rowId: row.id };
}
const rowOf = (id: number) => prismaBase.metaCapiEvent.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  tenantId = (await createTenant('CAPI Sender Tenant')).id;
  productId = (await prismaBase.product.create({
    data: { name: 'P', sku: `SKU-${SUFFIX}`, category: 'test', price: 50, stockQuantity: 100, tenantId },
  })).id;
  customerId = (await prismaBase.customer.create({
    data: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: `+2332${String(SUFFIX).slice(-8)}`, email: 'ama@example.com', address: '3 Test Rd', state: 'Greater Accra', area: 'Accra', tenantId },
  })).id;
  const mkForm = async (slug: string, pixel: string, token: string, extra: Record<string, unknown> = {}) =>
    (await prismaBase.checkoutForm.create({
      data: { currency: 'GHS', name: slug, slug: `${slug}-${SUFFIX}`, productId, fields: [], styling: {}, regions: [], pixelConfig: { facebookPixelId: pixel }, metaCapiAccessToken: token, tenantId, ...extra } as any,
    })).id;
  formA = await mkForm('capi-a', '111111111', TOKEN_A);
  formB = await mkForm('capi-b', '222222222', TOKEN_B);
  formC = await mkForm('capi-c', '333333333', TOKEN_C);
}, 30000);

beforeEach(async () => {
  // each test starts from an empty outbox
  await prismaBase.metaCapiEvent.deleteMany({ where: { tenantId } });
  fetchMock = jest.spyOn(global, 'fetch') as any;
  fetchMock.mockImplementation(async () => okReply());
});

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('sendPendingCapiEvents (real DB, mocked Meta)', () => {
  it('builds one batch from mixed rows: no user agent goes system_generated and does not fail the batch', async () => {
    const web = await mkRow({ clientUserAgent: 'Mozilla/5.0 buyer', eventSourceUrl: 'https://shop.example.com/p', clientIp: '41.66.1.2' });
    const sys = await mkRow({ eventName: 'OrderDelivered', submission: { ipAddress: '41.66.9.9', userAgent: 'form-ua' } });
    const summary = await run();

    expect(summary).toMatchObject({ sent: 2, failed: 0, skipped: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(urlOf(0)).toContain('/111111111/events?access_token=');
    const { data, test_event_code } = bodyOf(0);
    expect(test_event_code).toBeUndefined();
    expect(data).toHaveLength(2);

    const [a, b] = data; // oldest eventTime first, both a minute old: ids tell them apart
    const w = [a, b].find((e: any) => e.event_id === `order-${web.orderId}-OrderConfirmed`);
    const s = [a, b].find((e: any) => e.event_id === `order-${sys.orderId}-OrderDelivered`);
    expect(w).toMatchObject({
      event_name: 'OrderConfirmed', action_source: 'website', event_source_url: 'https://shop.example.com/p',
      custom_data: { value: 120.5, currency: 'GHS', content_ids: [productId], content_type: 'product', order_id: String(web.orderId) },
    });
    expect(typeof w.event_time).toBe('number');
    expect(w.user_data).toMatchObject({ client_ip_address: '41.66.1.2', client_user_agent: 'Mozilla/5.0 buyer', fbp: 'fb.1.1.2', fbc: 'fb.1.1.click' });
    expect(w.user_data.em).toMatch(/^[0-9a-f]{64}$/);
    expect(w.user_data.external_id).toMatch(/^[0-9a-f]{64}$/);
    expect(s).toMatchObject({ event_name: 'OrderDelivered', action_source: 'system_generated' });
    expect(s.event_source_url).toBeUndefined();
    // columns empty on the order: ip and user agent come from the latest form submission
    expect(s.user_data).toMatchObject({ client_ip_address: '41.66.9.9', client_user_agent: 'form-ua' });

    for (const id of [web.rowId, sys.rowId]) {
      expect(await rowOf(id)).toMatchObject({ status: 'sent', fbtraceId: 'TRACE_OK', attempts: 0, lastError: null });
      expect((await rowOf(id)).sentAt).toBeInstanceOf(Date);
    }
  });

  it('sends the form test event code with the batch', async () => {
    await prismaBase.checkoutForm.update({ where: { id: formA }, data: { metaCapiTestEventCode: 'TEST123' } });
    try {
      await mkRow();
      await run();
      expect(bodyOf(0).test_event_code).toBe('TEST123');
    } finally {
      await prismaBase.checkoutForm.update({ where: { id: formA }, data: { metaCapiTestEventCode: null } });
    }
  });

  it('groups rows by pixel: two pixels make two requests', async () => {
    const a1 = await mkRow({ form: formA });
    const a2 = await mkRow({ form: formA, eventName: 'OrderDelivered' });
    const b1 = await mkRow({ form: formB });
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const byPixel = new Map([0, 1].map((i) => [urlOf(i).split('/')[4], bodyOf(i).data.length]));
    expect(byPixel).toEqual(new Map([['111111111', 2], ['222222222', 1]]));
    expect(urlOf(0) + urlOf(1)).toContain(encodeURIComponent(TOKEN_A));
    for (const r of [a1, a2, b1]) expect((await rowOf(r.rowId)).status).toBe('sent');
  });

  it('an event older than 7 days is skipped_too_old and not sent', async () => {
    const old = await mkRow({ eventTime: new Date(Date.now() - 8 * 24 * 3600_000) });
    const summary = await run();
    expect(summary.skipped).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await rowOf(old.rowId)).status).toBe('skipped_too_old');
  });

  it('a soft-deleted order is skipped_deleted, final: a later run never picks it up again', async () => {
    const del = await mkRow({ deletedAt: new Date() });
    await run();
    expect((await rowOf(del.rowId)).status).toBe('skipped_deleted');
    await run();
    expect((await rowOf(del.rowId)).status).toBe('skipped_deleted');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an order with no Meta config is skipped_no_config', async () => {
    const none = await mkRow({ form: null });
    const noToken = await (async () => {
      const f = await prismaBase.checkoutForm.create({
        data: { currency: 'GHS', name: 'no token', slug: `capi-nt-${SUFFIX}`, productId, fields: [], styling: {}, regions: [], pixelConfig: { facebookPixelId: '333' }, tenantId } as any,
      });
      return mkRow({ form: f.id });
    })();
    await run();
    expect((await rowOf(none.rowId)).status).toBe('skipped_no_config');
    expect((await rowOf(noToken.rowId)).status).toBe('skipped_no_config');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('five failed tries then failed; the wait is 1, 2, 4, 8 minutes and a row not yet due is left alone', async () => {
    fetchMock.mockImplementation(async () => reply(500, { error: { message: 'Service unavailable', code: 2 } }));
    const { rowId } = await mkRow();
    let now = new Date();
    for (let n = 1; n <= 4; n++) {
      await run(now);
      const row = await rowOf(rowId);
      expect(row).toMatchObject({ status: 'pending', attempts: n });
      expect(row.nextAttemptAt!.getTime()).toBe(now.getTime() + backoffMs(n));
      expect(row.lastError).toContain('HTTP 500');
      // not due yet: no request
      fetchMock.mockClear();
      await run(new Date(now.getTime() + backoffMs(n) - 1000));
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await rowOf(rowId)).attempts).toBe(n);
      now = new Date(now.getTime() + backoffMs(n) + 1000);
    }
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([60_000, 120_000, 240_000, 480_000]);
    await run(now);
    expect(await rowOf(rowId)).toMatchObject({ status: 'failed', attempts: 5, nextAttemptAt: null });
  });

  it('a network error counts as a failed try', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const { rowId } = await mkRow();
    await run();
    expect(await rowOf(rowId)).toMatchObject({ status: 'pending', attempts: 1, lastError: 'Could not reach Meta' });
  });

  it('Meta code 190 fails the whole batch at once with "token invalid" and warns once per run', async () => {
    fetchMock.mockImplementation(async () => reply(400, { error: { message: `Invalid OAuth access token ${TOKEN_A}`, code: 190, fbtrace_id: 'T190' } }));
    const a = await mkRow({ form: formA });
    const a2 = await mkRow({ form: formA, eventName: 'OrderDelivered' });
    const b = await mkRow({ form: formB }); // a second pixel, also 190: still one warning for the tenant
    await run();
    for (const r of [a, a2, b]) {
      expect(await rowOf(r.rowId)).toMatchObject({ status: 'failed', lastError: 'token invalid', attempts: 0, nextAttemptAt: null });
    }
    const warns = (logger.warn as jest.Mock).mock.calls.filter((c) => String(c[0]).includes('token invalid'));
    expect(warns).toHaveLength(1);
  });

  it('a token never reaches a log line or lastError, even when Meta or the network echoes it', async () => {
    fetchMock.mockImplementationOnce(async () => reply(400, { error: { message: `Bad request for access_token=${TOKEN_A} and ${TOKEN_A}`, code: 100 } }));
    const first = await mkRow({ form: formA });
    await run();
    fetchMock.mockImplementationOnce(async () => { throw new Error(`failed https://graph.facebook.com/v1/222222222/events?access_token=${TOKEN_B}`); });
    const second = await mkRow({ form: formB });
    await run();
    fetchMock.mockImplementation(async () => okReply());
    await mkRow({ form: formA });
    await run();

    for (const id of [first.rowId, second.rowId]) {
      const row = await rowOf(id);
      expect(row.lastError).toBeTruthy();
      expect(JSON.stringify(row)).not.toContain(TOKEN_A);
      expect(JSON.stringify(row)).not.toContain(TOKEN_B);
    }
    const logged = JSON.stringify([
      ...(logger.info as jest.Mock).mock.calls, ...(logger.warn as jest.Mock).mock.calls,
      ...(logger.error as jest.Mock).mock.calls, ...(logger.debug as jest.Mock).mock.calls,
    ]);
    expect(logged).not.toContain(TOKEN_A);
    expect(logged).not.toContain(TOKEN_B);
    expect(logged).not.toContain('EAAtoken');
  });

  it('removes every copy of a token that Meta echoes more than once', async () => {
    fetchMock.mockImplementationOnce(async () => reply(400, { error: { message: `token ${TOKEN_C} is bad; ${TOKEN_C} again; ${TOKEN_C} once more`, code: 100 } }));
    const { rowId } = await mkRow({ form: formC });
    await run();
    const row = await rowOf(rowId);
    expect(row.lastError).toContain('[redacted]');
    expect(row.lastError).not.toContain(TOKEN_C);
  });
});
