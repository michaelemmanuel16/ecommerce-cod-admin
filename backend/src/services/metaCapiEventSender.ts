import { MetaCapiEventName, Prisma } from '@prisma/client';
import prisma from '../utils/prisma';
import logger from '../utils/logger';
import * as Money from '../utils/money';
import { withSoftDeleted } from '../utils/prismaExtensions';
import { redactSecrets } from '../utils/safeError';
import { buildUserData, postCapiEvents, metaConfigFromOrder, metaConfigFormOf, orderClientData, MetaConfig } from './metaCapiService';
import { META_CONFIG_ORDER_SELECT } from './metaConfigSelect';
import { trackingEnabled } from '../utils/trackingEnabled';

/**
 * M8b (COD-202): the sender behind the OrderConfirmed / OrderDelivered outbox (COD-201). Runs once per tenant
 * (the queue wraps it in forEachTenant): picks the due `pending` rows, skips the ones that can never send, groups
 * the rest by pixel, posts each group to Meta in batches and writes the outcome on every row.
 * Tokens never reach a log line or `lastError`.
 */

const MAX_BATCH = 1000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // Meta refuses events older than 7 days
const MAX_ATTEMPTS = 5;
const TOKEN_INVALID_CODE = 190;

/** COD-226: a row in a final status is kept this many days after its last update, then purged. `pending` rows are never purged. */
export const CAPI_OUTBOX_RETENTION_DAYS = 90;

/** COD-226: an order in one of these statuses (or a soft-deleted order) is finished; its buyer IP and browser text may be cleared. */
const FINISHED_ORDER_STATUSES = ['delivered', 'digital_delivered', 'returned', 'cancelled', 'failed_delivery', 'payment_failed'];

/** Wait before the next try after the n-th failed try (n = 1..4): 1, 2, 4, 8 minutes. */
export const backoffMs = (failedTries: number): number => 2 ** (failedTries - 1) * 60_000;

const ORDER_SELECT = {
  id: true,
  deletedAt: true,
  customerId: true,
  totalAmount: true,
  fbp: true,
  fbc: true,
  clientIp: true,
  clientUserAgent: true,
  eventSourceUrl: true,
  customer: { select: { email: true, phoneNumber: true, firstName: true, lastName: true, state: true, area: true } },
  // Same relations as the config lookup, so the config is built from this read with no second query per row.
  ...META_CONFIG_ORDER_SELECT,
  formSubmissions: {
    ...META_CONFIG_ORDER_SELECT.formSubmissions,
    select: { ipAddress: true, userAgent: true, ...META_CONFIG_ORDER_SELECT.formSubmissions.select },
  },
} as const;

type SendOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

type Pending = { id: number; orderId: number; eventName: MetaCapiEventName; eventId: string; eventTime: Date; attempts: number };

/** One event in Meta's shape. `action_source` is `website` only when the order holds both the browser user agent and the page URL. */
function buildEvent(row: Pending, order: SendOrder, config: MetaConfig): Record<string, unknown> {
  const submission = order.formSubmissions[0];
  const website = Boolean(order.clientUserAgent && order.eventSourceUrl);
  return {
    event_name: row.eventName,
    event_time: Math.floor(row.eventTime.getTime() / 1000),
    event_id: row.eventId,
    action_source: website ? 'website' : 'system_generated',
    ...(website ? { event_source_url: order.eventSourceUrl } : {}),
    user_data: buildUserData({
      customer: order.customer,
      fbp: order.fbp,
      fbc: order.fbc,
      ...orderClientData(order, submission),
      country: config.country,
      externalId: order.customerId,
    }),
    custom_data: {
      // Meta needs a JSON number (a Decimal serializes as a string): external boundary, display value only
      value: Money.parse(order.totalAmount).toNumber(),
      currency: config.currency || 'GHS',
      content_ids: [config.productId],
      content_type: 'product',
      order_id: String(order.id),
    },
  };
}

export interface SendSummary { sent: number; failed: number; retrying: number; skipped: number }

/** Send the due pending rows of the current tenant. Call inside runInTenant. */
export async function sendPendingCapiEvents(tenantId: string, now: Date = new Date()): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, failed: 0, retrying: 0, skipped: 0 };
  // Staging and local runs never reach the live pixel. Rows are still written on staging (writeCapiEventRows does not
  // check tracking), but they stay pending there and are never sent.
  if (!trackingEnabled()) return summary;
  const rows: Pending[] = await prisma.metaCapiEvent.findMany({
    where: { status: 'pending', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    orderBy: { eventTime: 'asc' },
    take: MAX_BATCH,
    select: { id: true, orderId: true, eventName: true, eventId: true, eventTime: true, attempts: true },
  });
  if (rows.length === 0) return summary;

  const mark = async (ids: number[], data: Record<string, unknown>) => {
    if (ids.length > 0) await prisma.metaCapiEvent.updateMany({ where: { id: { in: ids } }, data });
  };

  // A soft-deleted order is hidden from a plain query, so it is read with the filter off and judged on deletedAt.
  const orders = new Map<number, SendOrder>(
    (await withSoftDeleted(() => prisma.order.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.orderId))] } },
      select: ORDER_SELECT,
    }))).map((o) => [o.id, o]),
  );

  // The config of a form is built (and its token decrypted) once per run, however many rows use that form.
  const configByForm = new Map<number, MetaConfig | null>();
  const configOf = (order: SendOrder): MetaConfig | null => {
    const formId = metaConfigFormOf(order)?.id;
    if (formId === undefined) return null;
    if (!configByForm.has(formId)) configByForm.set(formId, metaConfigFromOrder(order));
    return configByForm.get(formId) ?? null;
  };

  // 1. Rows that can never send, before any batching
  const groups = new Map<string, { config: MetaConfig; items: { row: Pending; order: SendOrder }[] }>();
  const skipped: Record<'skipped_too_old' | 'skipped_deleted' | 'skipped_no_config', number[]> = {
    skipped_too_old: [], skipped_deleted: [], skipped_no_config: [],
  };
  for (const row of rows) {
    const order = orders.get(row.orderId);
    if (now.getTime() - row.eventTime.getTime() > MAX_AGE_MS) { skipped.skipped_too_old.push(row.id); continue; }
    if (!order || order.deletedAt) { skipped.skipped_deleted.push(row.id); continue; }
    const config = configOf(order);
    if (!config) { skipped.skipped_no_config.push(row.id); continue; }
    // One request per pixel and token (and test code, which belongs to the request, not the event)
    const key = JSON.stringify([config.pixelId, config.accessToken, config.testEventCode]);
    const group = groups.get(key) ?? { config, items: [] };
    group.items.push({ row, order });
    groups.set(key, group);
  }
  for (const [status, ids] of Object.entries(skipped)) {
    await mark(ids, { status });
    summary.skipped += ids.length;
  }

  // 2. Send each pixel's rows in batches of up to 1000 events (Meta's limit per request).
  // The read above also takes at most MAX_BATCH rows, so today each pixel needs one request.
  // Keep this loop: it keeps every request inside Meta's limit if that read limit grows.
  let tokenWarned = false;
  for (const { config, items } of groups.values()) {
    for (let i = 0; i < items.length; i += MAX_BATCH) {
      const batch = items.slice(i, i + MAX_BATCH);
      const ids = batch.map((b) => b.row.id);
      let lastError: string;
      try {
        const result = await postCapiEvents(
          config.pixelId, config.accessToken,
          batch.map((b) => buildEvent(b.row, b.order, config)),
          config.testEventCode,
        );
        if (result.ok) {
          await mark(ids, { status: 'sent', sentAt: new Date(), fbtraceId: result.fbtraceId ?? null, lastError: null, nextAttemptAt: null });
          summary.sent += ids.length;
          continue;
        }
        if (result.errorCode === TOKEN_INVALID_CODE) {
          await mark(ids, { status: 'failed', lastError: 'token invalid', fbtraceId: result.fbtraceId ?? null, nextAttemptAt: null });
          summary.failed += ids.length;
          if (!tokenWarned) {
            tokenWarned = true;
            logger.warn('Meta CAPI token invalid: events marked failed', { tenantId, formId: config.formId });
          }
          continue;
        }
        lastError = `Meta answered HTTP ${result.status}${result.errorCode ? ` (code ${result.errorCode})` : ''}${result.errorMessage ? `: ${result.errorMessage}` : ''}`;
      } catch (err: any) {
        lastError = err?.name === 'TimeoutError' ? 'Meta did not answer in time' : 'Could not reach Meta';
      }
      // split/join removes every copy of the token, not only the first one
      lastError = redactSecrets(lastError).split(config.accessToken).join('[redacted]');

      // A failed try: count it, wait 1, 2, 4, 8 minutes, and give up after the 5th
      const byAttempts = new Map<number, number[]>();
      for (const { row } of batch) byAttempts.set(row.attempts, [...(byAttempts.get(row.attempts) ?? []), row.id]);
      for (const [attempts, rowIds] of byAttempts) {
        const failedTries = attempts + 1;
        if (failedTries >= MAX_ATTEMPTS) {
          await mark(rowIds, { status: 'failed', attempts: failedTries, lastError, nextAttemptAt: null });
          summary.failed += rowIds.length;
        } else {
          await mark(rowIds, { attempts: failedTries, lastError, nextAttemptAt: new Date(now.getTime() + backoffMs(failedTries)) });
          summary.retrying += rowIds.length;
        }
      }
    }
  }

  logger.info('Meta CAPI sender run done', { tenantId, ...summary });
  return summary;
}

/**
 * COD-226: delete the final outbox rows of this tenant (sent, failed and every skipped_*) not updated for
 * CAPI_OUTBOX_RETENTION_DAYS. Pending rows stay. Returns the number deleted.
 */
export async function purgeOldCapiEvents(tenantId: string, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - CAPI_OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await prisma.metaCapiEvent.deleteMany({
    where: { tenantId, status: { not: 'pending' }, updatedAt: { lt: cutoff } },
  });
  if (count > 0) logger.info(`Meta CAPI outbox purge: ${count} old row(s) deleted`, { tenantId });
  return count;
}

/**
 * COD-226: clears the buyer IP and browser text (user agent) on finished orders and their form submissions
 * after CAPI_OUTBOX_RETENTION_DAYS (the same 90-day rule as the outbox purge). Open orders keep them.
 * Raw SQL on purpose: Prisma updateMany would also set `updated_at`, and KPI, profit and commission code read
 * order `updated_at` as the date for old rows, and the status edit uses it as a version check. This UPDATE
 * touches only the two columns. A cleared row no longer matches the filter, so it is not picked twice.
 * Only the counts are logged, never the values.
 */
export async function clearOldBuyerNetworkData(tenantId: string, now: Date = new Date()): Promise<{ orders: number; submissions: number }> {
  const cutoff = new Date(now.getTime() - CAPI_OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const finished = Prisma.sql`(o.deleted_at IS NOT NULL OR o.status::text IN (${Prisma.join(FINISHED_ORDER_STATUSES)}))`;
  const orders = await prisma.$executeRaw`
    UPDATE orders o SET client_ip = NULL, client_user_agent = NULL
    WHERE o.tenant_id = ${tenantId} AND o.updated_at < ${cutoff}
      AND (o.client_ip IS NOT NULL OR o.client_user_agent IS NOT NULL)
      AND ${finished}`;
  const submissions = await prisma.$executeRaw`
    UPDATE form_submissions s SET ip_address = NULL, user_agent = NULL
    WHERE s.tenant_id = ${tenantId} AND s.created_at < ${cutoff}
      AND (s.ip_address IS NOT NULL OR s.user_agent IS NOT NULL)
      AND (s.order_id IS NULL OR EXISTS (SELECT 1 FROM orders o WHERE o.id = s.order_id AND ${finished}))`;
  if (orders > 0 || submissions > 0) logger.info(`Buyer network data cleared: ${orders} order(s), ${submissions} form submission(s)`, { tenantId });
  return { orders, submissions };
}
