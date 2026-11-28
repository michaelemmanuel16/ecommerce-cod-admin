import { MetaCapiEventName } from '@prisma/client';
import prisma from '../utils/prisma';
import logger from '../utils/logger';
import * as Money from '../utils/money';
import { withSoftDeleted } from '../utils/prismaExtensions';
import { redactSecrets } from '../utils/safeError';
import { buildUserData, postCapiEvents, resolveMetaConfig, MetaConfig, UserDataCustomer } from './metaCapiService';

/**
 * M8b (COD-202): the sender behind the OrderConfirmed / OrderDelivered outbox (COD-201). Runs once per tenant
 * (the queue wraps it in forEachTenant): picks the due `pending` rows, skips the ones that can never send, groups
 * the rest by pixel, posts each group to Meta in batches and writes the outcome on every row.
 * Tokens never reach a log line or `lastError`.
 */

export const MAX_BATCH = 1000;
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // Meta refuses events older than 7 days
export const MAX_ATTEMPTS = 5;
export const TOKEN_INVALID_CODE = 190;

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
  formSubmissions: { orderBy: { createdAt: 'desc' as const }, take: 1, select: { ipAddress: true, userAgent: true } },
} as const;

type SendOrder = {
  id: number; customerId: number; totalAmount: unknown; fbp: string | null; fbc: string | null;
  clientIp: string | null; clientUserAgent: string | null; eventSourceUrl: string | null;
  customer: UserDataCustomer | null;
  formSubmissions: { ipAddress: string | null; userAgent: string | null }[];
};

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
      clientIp: order.clientIp ?? submission?.ipAddress,
      clientUserAgent: order.clientUserAgent ?? submission?.userAgent,
      country: config.country,
      externalId: order.customerId,
    }),
    custom_data: {
      // Meta needs a JSON number (a Decimal serializes as a string): external boundary, display value only
      value: Money.parse(order.totalAmount as Money.MoneyInput).toNumber(),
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
  const orders = new Map<number, SendOrder & { deletedAt: Date | null }>(
    (await withSoftDeleted(() => prisma.order.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.orderId))] } },
      select: ORDER_SELECT,
    })) as any[]).map((o) => [o.id, o]),
  );

  // 1. Rows that can never send, before any batching
  const groups = new Map<string, { config: MetaConfig; items: { row: Pending; order: SendOrder }[] }>();
  const tooOld: number[] = [];
  const deleted: number[] = [];
  const noConfig: number[] = [];
  for (const row of rows) {
    const order = orders.get(row.orderId);
    if (now.getTime() - row.eventTime.getTime() > MAX_AGE_MS) { tooOld.push(row.id); continue; }
    if (!order || order.deletedAt) { deleted.push(row.id); continue; }
    const config = await resolveMetaConfig(row.orderId);
    if (!config) { noConfig.push(row.id); continue; }
    // One request per pixel and token (and test code, which belongs to the request, not the event)
    const key = JSON.stringify([config.pixelId, config.accessToken, config.testEventCode]);
    const group = groups.get(key) ?? { config, items: [] };
    group.items.push({ row, order });
    groups.set(key, group);
  }
  await mark(tooOld, { status: 'skipped_too_old' });
  await mark(deleted, { status: 'skipped_deleted' });
  await mark(noConfig, { status: 'skipped_no_config' });
  summary.skipped = tooOld.length + deleted.length + noConfig.length;

  // 2. Send each pixel's rows in batches of up to 1000 events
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
      lastError = redactSecrets(lastError).replace(config.accessToken, '[redacted]');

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
