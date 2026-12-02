import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../utils/prisma';
import logger from '../utils/logger';
import { decryptString } from '../utils/providerCrypto';
import * as Money from '../utils/money';
import { ADS_GRAPH_API_VERSION } from './metaOAuthService';
import { redactSecrets } from '../utils/safeError';
import { CONFIG_FORM_SELECT, META_CONFIG_ORDER_SELECT } from './metaConfigSelect';
import { isPixelId } from '../utils/checkoutFormRules';
import { trackingEnabled } from '../utils/trackingEnabled';

// Meta Conversion API (server-side Purchase events). Restores conversion signal
// that iOS / in-app-browser blockers eat from the client-side Pixel. Events
// carry the same event_id as the client Pixel so Meta deduplicates them.
//
// Best-effort by contract: a CAPI failure NEVER breaks the order flow. The
// caller fires this and ignores the result; everything here is wrapped so it
// can't throw into the order path.

// Minimal full-name → ISO-3166 alpha-2 map for the markets CodAdmin serves.
// Meta wants a lowercased 2-letter country code; unknown names are omitted
// rather than sent wrong.
const COUNTRY_ISO: Record<string, string> = {
  ghana: 'gh',
  nigeria: 'ng',
  kenya: 'ke',
  'south africa': 'za',
};

// Same Graph version as the M8 ads/insights calls (defined once in metaOAuthService).
const GRAPH_URL = (pixelId: string, accessToken: string): string =>
  `https://graph.facebook.com/${ADS_GRAPH_API_VERSION}/${pixelId}/events?access_token=${encodeURIComponent(accessToken)}`;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

// Trims empty/whitespace strings to undefined so `compact` drops them — used for
// the un-hashed match keys (fbp/fbc/ip/ua) that Meta wants raw, not SHA-256'd.
const raw = (value: string | null | undefined): string | undefined => {
  const v = value?.trim();
  return v ? v : undefined;
};

// SHA-256 of a normalized (trimmed, lowercased) value — Meta's required hashing
// for PII match keys. Returns undefined for empty input so the key is dropped.
function hash(value: string | null | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase();
  return normalized ? sha256(normalized) : undefined;
}

// Country calling code + national number length (without the trunk 0), keyed by the
// form's country text lowercased with spaces removed. Other markets send no phone.
const PHONE_RULES: Record<string, { code: string; national: number }> = {
  ghana: { code: '233', national: 9 },
  nigeria: { code: '234', national: 10 },
};

/**
 * Turn a phone into E.164 digits (no '+') for Meta, or undefined when it fits no rule.
 * Strips non-digits, then per country: `0` + national → code + national; national alone →
 * code + national; code + national → kept. Unknown country or odd length → undefined.
 */
export function normalizePhone(phone: string | null | undefined, country: string | null | undefined): string | undefined {
  const digits = phone?.replace(/\D/g, '');
  const rule = PHONE_RULES[(country || '').toLowerCase().replace(/\s+/g, '')];
  if (!digits || !rule) return undefined;
  const { code, national } = rule;
  if (digits.length === code.length + national && digits.startsWith(code)) return digits;
  if (digits.length === national + 1 && digits.startsWith('0')) return code + digits.slice(1);
  if (digits.length === national) return code + digits;
  return undefined;
}

// Hash the normalized phone; undefined (key dropped) when it can't be normalized.
function hashPhone(value: string | null | undefined, country: string | null | undefined): string | undefined {
  const normalized = normalizePhone(value, country);
  return normalized ? sha256(normalized) : undefined;
}

// Drops undefined keys so the hashed user_data object only carries real match keys.
function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The form's pixel id as text. An old row may hold it as a JSON number; that is still a valid id. */
function pixelIdOf(pixelConfig: unknown): string | undefined {
  const v = (pixelConfig as { facebookPixelId?: unknown } | null)?.facebookPixelId;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return String(v);
  return typeof v === 'string' ? v : undefined;
}

/**
 * The buyer's IP and user agent for an event: the order's own columns first (set at intake), else the latest checkout
 * form submission. One rule for Purchase and the outbox sender.
 */
export function orderClientData(
  order: { clientIp?: string | null; clientUserAgent?: string | null },
  submission?: { ipAddress?: string | null; userAgent?: string | null } | null,
): { clientIp: string | null | undefined; clientUserAgent: string | null | undefined } {
  return {
    clientIp: order.clientIp ?? submission?.ipAddress,
    clientUserAgent: order.clientUserAgent ?? submission?.userAgent,
  };
}

export interface UserDataCustomer {
  email?: string | null;
  phoneNumber?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  state?: string | null;
  area?: string | null;
}

/**
 * The Meta `user_data` object: hashed phone (E.164), email, names, city/region, country and
 * external_id; raw fbp/fbc/IP/user agent. Keys with no value are dropped. Shared by every CAPI event.
 */
export function buildUserData(params: {
  customer?: UserDataCustomer | null;
  fbp?: string | null;
  fbc?: string | null;
  clientIp?: string | null;
  clientUserAgent?: string | null;
  country?: string | null;
  externalId?: string | number | null;
}): Record<string, unknown> {
  const { customer, country } = params;
  return compact({
    em: hash(customer?.email),
    ph: hashPhone(customer?.phoneNumber, country),
    fn: hash(customer?.firstName),
    ln: hash(customer?.lastName),
    ct: hash(customer?.area || customer?.state),
    country: hash(COUNTRY_ISO[(country || '').trim().toLowerCase()]),
    external_id: params.externalId != null ? hash(String(params.externalId)) : undefined,
    // Un-hashed match keys — Meta requires these RAW, never SHA-256'd. fbp/fbc
    // are the strongest signals when PII (email) is fake/blank, as it often is for COD.
    fbp: raw(params.fbp),
    fbc: raw(params.fbc),
    client_ip_address: raw(params.clientIp),
    client_user_agent: raw(params.clientUserAgent),
  });
}

export interface MetaConfig {
  formId: number;
  pixelId: string;
  accessToken: string;
  testEventCode: string | null;
  country: string;
  currency: string;
  productId: number;
}

type ConfigForm = Prisma.CheckoutFormGetPayload<{ select: typeof CONFIG_FORM_SELECT }>;
export type OrderForMetaConfig = Prisma.OrderGetPayload<{ select: typeof META_CONFIG_ORDER_SELECT }>;

/** D2 lookup order: the form of the order's latest FormSubmission; else the webhook config's tracking form; else none. */
export const metaConfigFormOf = (order: OrderForMetaConfig): ConfigForm | null =>
  order.formSubmissions[0]?.form ?? order.webhookConfig?.trackingForm ?? null;

/**
 * Pure half of `resolveMetaConfig`: the Meta config of an order that is already loaded with META_CONFIG_ORDER_SELECT.
 * A form with no pixel ID or no decryptable token is no config (null). The token is never logged.
 */
export function metaConfigFromOrder(order: OrderForMetaConfig): MetaConfig | null {
  const form = metaConfigFormOf(order);
  if (!form) return null;

  const pixelId = pixelIdOf(form.pixelConfig);
  const accessToken = decryptString(form.metaCapiAccessToken);
  if (!pixelId || !accessToken) return null;
  if (!isPixelId(pixelId)) {
    logger.warn('Meta CAPI skipped: the pixel id is not digits only', { formId: form.id });
    return null;
  }

  return {
    formId: form.id,
    pixelId,
    accessToken,
    testEventCode: form.metaCapiTestEventCode ?? null,
    country: form.country,
    currency: form.currency,
    productId: form.productId,
  };
}

/**
 * The one place that answers "which Meta pixel and token does this order use?" (D2): loads the order, then
 * `metaConfigFromOrder`. Reads through the tenant-scoped prisma.
 */
export async function resolveMetaConfig(orderId: number): Promise<MetaConfig | null> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: META_CONFIG_ORDER_SELECT });
  return order ? metaConfigFromOrder(order) : null;
}

// Shared send-path for every CAPI event type: wrap the event in Meta's envelope,
// POST it, and log the outcome. Returns Meta's status and answer so the caller can
// run post-send bookkeeping (e.g. marking an order fired) or pass the answer on.
// Assumes the outer caller's try/catch handles network errors — keeps each event fn a one-liner.
async function postCapiEvent(
  eventLabel: string,
  pixelId: string,
  accessToken: string,
  event: Record<string, unknown>,
  testEventCode: string | null | undefined,
  logCtx: Record<string, unknown>,
  timeoutMs?: number,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const body = {
    data: [event],
    ...(testEventCode ? { test_event_code: testEventCode } : {}),
  };

  const res = await fetch(GRAPH_URL(pixelId, accessToken), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });

  const text = await res.text().catch(() => '');
  let answer: unknown = text;
  try {
    answer = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: keep the text
  }
  if (!res.ok) {
    logger.warn(`Meta CAPI ${eventLabel} event rejected`, { ...logCtx, status: res.status, body: text.slice(0, 500) });
  } else {
    logger.info(`Meta CAPI ${eventLabel} event sent`, { ...logCtx, eventId: event.event_id });
  }
  return { ok: res.ok, status: res.status, body: answer };
}

export interface CapiBatchResult {
  ok: boolean;
  status: number;
  /** Meta's error code (190 = the token is invalid), when it sent one. */
  errorCode?: number;
  /** Meta's error text with token values removed. */
  errorMessage?: string;
  fbtraceId?: string;
}

/**
 * Send a batch of events to one pixel in one request (the CAPI sender queue, COD-202). Never throws on an HTTP
 * answer: the caller reads `ok`, `errorCode` and `fbtraceId`. A network error or a timeout does throw.
 * Nothing here logs the token or the request URL.
 */
export async function postCapiEvents(
  pixelId: string,
  accessToken: string,
  events: Record<string, unknown>[],
  testEventCode: string | null | undefined,
  timeoutMs = 30_000,
): Promise<CapiBatchResult> {
  const res = await fetch(GRAPH_URL(pixelId, accessToken), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: events, ...(testEventCode ? { test_event_code: testEventCode } : {}) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => '');
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: no code or trace id
  }
  if (res.ok) return { ok: true, status: res.status, fbtraceId: body?.fbtrace_id };
  const message = typeof body?.error?.message === 'string' ? redactSecrets(body.error.message).split(accessToken).join('[redacted]') : undefined;
  return {
    ok: false,
    status: res.status,
    errorCode: typeof body?.error?.code === 'number' ? body.error.code : undefined,
    errorMessage: message?.slice(0, 300),
    fbtraceId: body?.error?.fbtrace_id,
  };
}

/**
 * Fire a server-side Purchase event for an order, if its checkout form has Meta
 * CAPI configured. Idempotent via Order.capiEventFired, so it's safe to call
 * from every settlement site (COD create / Paystack verify / webhook). Loads
 * everything it needs from the orderId so each call site is a one-liner.
 */
async function fireCapiPurchaseEvent(orderId: number): Promise<void> {
  // Staging and local runs never reach the live pixel.
  if (!trackingEnabled()) return;
  try {
    // The order, its customer and the checkout submission (IP/UA). The Meta config
    // (pixel, token, form settings) comes from metaConfigFromOrder, off the same read.
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        customerId: true,
        totalAmount: true,
        paymentReference: true,
        capiEventFired: true,
        fbp: true,
        fbc: true,
        clientIp: true,
        clientUserAgent: true,
        customer: {
          select: { email: true, phoneNumber: true, firstName: true, lastName: true, state: true, area: true },
        },
        ...META_CONFIG_ORDER_SELECT,
        formSubmissions: {
          ...META_CONFIG_ORDER_SELECT.formSubmissions,
          select: { ipAddress: true, userAgent: true, ...META_CONFIG_ORDER_SELECT.formSubmissions.select },
        },
      },
    });
    if (!order) return;

    // Idempotency: only the first settlement site fires; the rest no-op.
    if (order.capiEventFired) return;

    // CAPI not configured for this order — nothing to do.
    const config = metaConfigFromOrder(order);
    if (!config) return;

    const submission = order.formSubmissions[0];
    const userData = buildUserData({
      customer: order.customer,
      fbp: order.fbp,
      fbc: order.fbc,
      // IP/UA: the order's own columns first, then the checkout submission that created it.
      ...orderClientData(order, submission),
      country: config.country,
      externalId: order.customerId,
    });

    const event = {
      event_name: 'Purchase',
      event_time: Math.floor(Date.now() / 1000),
      action_source: 'website',
      // Same id as the client Pixel Purchase → Meta dedupes browser+server.
      event_id: order.paymentReference || String(order.id),
      user_data: userData,
      custom_data: {
        // Meta needs a JSON number here (a Decimal serializes as a string): external boundary, display value only
        value: Money.parse(order.totalAmount).toNumber(),
        currency: config.currency || 'GHS',
        content_ids: [config.productId],
        content_type: 'product',
      },
    };

    const { ok } = await postCapiEvent('Purchase', config.pixelId, config.accessToken, event, config.testEventCode, { orderId });
    if (!ok) return; // leave capiEventFired false so a later settlement site can retry

    // Mark fired only after a successful POST so a transient failure can retry.
    await prisma.order.update({ where: { id: orderId }, data: { capiEventFired: true } });
  } catch (err: any) {
    // Best-effort: never propagate into the order flow.
    logger.error('Meta CAPI fire failed (non-fatal)', { orderId, error: err?.message });
  }
}

/**
 * Fire a server-side InitiateCheckout event when a buyer loads a checkout form.
 *
 * There is no order yet at this point, so this loads pixel/CAPI config straight
 * from the form (by slug) and carries no PII — it relies on fbp/fbc + IP/UA for
 * matching. The client Pixel fires the same event with the same `eventId`, so
 * Meta dedupes browser+server. Best-effort: never throws into the request.
 *
 * Unlike Purchase there's no idempotency flag — InitiateCheckout isn't a
 * conversion and the shared eventId dedupes any repeats within Meta.
 */
async function fireCapiInitiateCheckoutEvent(params: {
  slug: string;
  eventId?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  eventSourceUrl?: string | null;
  clientIpAddress?: string | null;
  clientUserAgent?: string | null;
}): Promise<void> {
  if (!trackingEnabled()) return;
  try {
    const form = await prisma.checkoutForm.findFirst({
      where: { slug: params.slug, isActive: true },
      select: {
        productId: true,
        currency: true,
        pixelConfig: true,
        metaCapiAccessToken: true,
        metaCapiTestEventCode: true,
      },
    });
    if (!form) return;

    const pixelId = pixelIdOf(form.pixelConfig);
    const accessToken = decryptString(form.metaCapiAccessToken);
    // CAPI not configured for this form — nothing to do.
    if (!pixelId || !accessToken) return;
    if (!isPixelId(pixelId)) {
      logger.warn('Meta CAPI skipped: the pixel id is not digits only', { slug: params.slug });
      return;
    }

    // No customer yet, so no phone to normalize; the form's country is left out on purpose (no PII at this step).
    const userData = buildUserData({
      fbp: params.fbp,
      fbc: params.fbc,
      clientIp: params.clientIpAddress,
      clientUserAgent: params.clientUserAgent,
    });
    // Meta rejects events with no match keys at all; skip rather than send a
    // guaranteed-rejected event (should not happen — IP/UA are always present).
    if (Object.keys(userData).length === 0) return;

    const eventId = raw(params.eventId);
    const eventSourceUrl = raw(params.eventSourceUrl);
    const event = {
      event_name: 'InitiateCheckout',
      event_time: Math.floor(Date.now() / 1000),
      action_source: 'website',
      // Same id as the client Pixel InitiateCheckout → Meta dedupes browser+server.
      ...(eventId ? { event_id: eventId } : {}),
      ...(eventSourceUrl ? { event_source_url: eventSourceUrl } : {}),
      user_data: userData,
      custom_data: {
        currency: form.currency || 'GHS',
        content_ids: [form.productId],
        content_type: 'product',
      },
    };

    await postCapiEvent('InitiateCheckout', pixelId, accessToken, event, form.metaCapiTestEventCode, {
      slug: params.slug,
    });
  } catch (err: any) {
    // Best-effort: never propagate into the request flow.
    logger.error('Meta CAPI InitiateCheckout fire failed (non-fatal)', { slug: params.slug, error: err?.message });
  }
}

/**
 * Send one test Purchase to Meta for the form editor's "Send a test event" button (F-416). It carries the form's
 * `test_event_code`, so Meta shows it in Test Events and counts no conversion. Returns Meta's answer as it came back.
 */
async function sendTestEvent(params: {
  pixelId: string;
  accessToken: string;
  testEventCode: string;
  currency: string | null;
  productId: number;
}): Promise<{ ok: boolean; status: number; metaResponse: unknown }> {
  const event = {
    event_name: 'Purchase',
    event_time: Math.floor(Date.now() / 1000),
    action_source: 'website',
    event_id: `test-${Date.now()}`,
    user_data: compact({ em: hash('test@example.com'), ph: hashPhone('233200000000', 'Ghana') }),
    custom_data: { value: 1, currency: params.currency || 'GHS', content_ids: [params.productId], content_type: 'product' },
  };
  if (!isPixelId(params.pixelId)) {
    return { ok: false, status: 0, metaResponse: { error: { message: 'The Facebook Pixel ID must be digits only.' } } };
  }
  try {
    const { ok, status, body } = await postCapiEvent('test', params.pixelId, params.accessToken, event, params.testEventCode, { productId: params.productId }, 10_000);
    return { ok, status, metaResponse: body };
  } catch (err: any) {
    logger.warn('Meta CAPI test event failed', { error: err?.message });
    return { ok: false, status: 0, metaResponse: { error: { message: err?.name === 'TimeoutError' ? 'Meta did not answer in 10 seconds.' : 'Could not reach Meta.' } } };
  }
}

export const metaCapiService = { fireCapiPurchaseEvent, fireCapiInitiateCheckoutEvent, sendTestEvent };
export default metaCapiService;
