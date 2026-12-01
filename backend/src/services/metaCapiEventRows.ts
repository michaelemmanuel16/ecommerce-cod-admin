import { MetaCapiEventName } from '@prisma/client';
import { TransactionClient } from '../utils/prisma';
import { resolveTenantId } from '../utils/tenantContext';
import { trackingEnabled } from '../utils/trackingEnabled';
import { DEFAULT_TIME_ZONE, localDate } from './kpi/dates';

/**
 * M8b (COD-201): the outbox rows for Meta CAPI OrderConfirmed / OrderDelivered events. The rows are written in the
 * transaction that moves the order (or creates it already confirmed); the sender queue (COD-202) posts them later.
 */

/** One id per order and event, so a repeat move or a re-import cannot send twice (Meta dedupes on it as well). */
export const capiEventId = (orderId: number, eventName: MetaCapiEventName): string => `order-${orderId}-${eventName}`;

/**
 * Write the row for `eventName`. New orders only (D8): an order with no `attributionQuality` was created before
 * M8b and never sends. A row that already exists is left as it is (`skipDuplicates`), so delivered -> returned
 * -> delivered writes one row and raises no error.
 */
export async function writeCapiEventRows(
  tx: TransactionClient,
  order: { id: number; tenantId?: string | null; attributionQuality?: string | null },
  eventName: MetaCapiEventName,
  eventTime: Date,
): Promise<void> {
  // Staging and local runs never send, so they write no rows (they would stay pending for ever).
  if (!trackingEnabled() || !order.attributionQuality) return;
  await tx.metaCapiEvent.createMany({
    data: [{
      tenantId: resolveTenantId(order.tenantId),
      orderId: order.id,
      eventName,
      eventId: capiEventId(order.id, eventName),
      eventTime,
    }],
    skipDuplicates: true,
  });
}

/**
 * When an order was delivered, for Meta: the latest of the delivery date, the last time it moved into
 * confirmed and its creation time (Meta wants delivered after confirmed). A delivery date on today in the store
 * zone means "just now", so it uses `now`. Never later than `now` (Meta rejects an event time in the future).
 */
export async function deliveredEventTime(
  tx: TransactionClient,
  order: { id: number; createdAt: Date },
  deliveryDate: Date | null | undefined,
  now: Date = new Date(),
): Promise<Date> {
  if (!deliveryDate || localDate(deliveryDate, DEFAULT_TIME_ZONE) === localDate(now, DEFAULT_TIME_ZONE)) return now;
  const confirmed = await tx.orderHistory.findFirst({
    where: { orderId: order.id, status: 'confirmed' },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  const latest = Math.max(deliveryDate.getTime(), confirmed?.createdAt.getTime() ?? 0, order.createdAt.getTime());
  return new Date(Math.min(latest, now.getTime()));
}
