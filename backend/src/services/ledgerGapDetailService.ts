/**
 * Detail of one `ledger_gap` Finding: which orders make the day's difference, and why (read only).
 *
 * The day totals come from the functions the ledger check uses (deliveredRevenueByDay, ledgerByDay). The lines split both
 * sides by order: the order side with deliveredRevenueByOrder (same moves query as the KPI), the ledger side from the net
 * 4010 + 4020 credits of each non-voided journal entry dated that day, tied to its order by source type and source id.
 * Only orders where the two sides differ are returned. Nothing is written and nothing is fixed here.
 */
import { Prisma } from '@prisma/client';
import prisma from '../utils/prisma';
import * as Money from '../utils/money';
import { AppError } from '../middleware/errorHandler';
import { GL_ACCOUNTS } from '../config/glAccounts';
import { currencyOfTenant } from '../utils/currency';
import { resolveTenantId } from '../utils/tenantContext';
import { deliveredRevenueByDay, deliveredRevenueByOrder } from './kpi/revenue';
import { getStoreTimeZone, localDate, shiftYmd, startOfDay, YMD } from './kpi/dates';
import { dayLabel, ledgerByDay } from './ledgerCheckService';
import { formatOrderNumber } from '../utils/orderNumber';

const TOLERANCE = '0.01';
/** Journal entries of these source types point at an order through sourceId. */
const ORDER_SOURCES = ['order_delivery', 'order_return', 'digital_sale'];

export type LedgerGapReasonCode = 'date_moved' | 'not_booked' | 'booked_not_delivered' | 'amount_differs' | 'no_order' | 'other';

export interface LedgerGapLine {
  /** Null for a ledger entry with no order behind it. */
  orderId: number | null;
  orderRef: string | null;
  status: string | null;
  /** What the orders side holds for this day (signed: a return is negative). */
  orderAmount: string;
  /** What the books hold for this day. */
  ledgerAmount: string;
  difference: string;
  /** Store-zone day the order was delivered (YYYY-MM-DD), null when unknown. */
  deliveryDate: string | null;
  /** Every day with a revenue entry for this order, any day. */
  ledgerEntryDates: string[];
  reason: { code: LedgerGapReasonCode; text: string };
}

export interface LedgerGapDetail {
  day: string;
  currency: string;
  orderRevenue: string;
  ledgerRevenue: string;
  gap: string;
  lines: LedgerGapLine[];
}

interface EntryRow { journalId: number; sourceType: string; sourceId: number | null; description: string; net: string }

const REVENUE_ENTRIES = (tenantId: string, extra: Prisma.Sql) => Prisma.sql`
  FROM account_transactions t
  JOIN journal_entries j ON j.id = t.journal_entry_id
  JOIN accounts a ON a.id = t.account_id
  WHERE t.tenant_id = ${tenantId} AND j.tenant_id = ${tenantId} AND NOT j.is_voided
    AND a.code IN (${GL_ACCOUNTS.PRODUCT_REVENUE}, ${GL_ACCOUNTS.DIGITAL_REVENUE}) ${extra}`;

function reasonFor(args: {
  orderAmount: Money.Money; ledgerAmount: Money.Money; day: string; status: string | null; deliveryDate: string | null;
  entryDays: string[]; currency: string;
}): LedgerGapLine['reason'] {
  const { orderAmount, ledgerAmount, day, status, deliveryDate, currency } = args;
  const elsewhere = args.entryDays.filter((d) => d !== day);
  const label = dayLabel(day);
  const delivered = status === 'delivered' || status === 'digital_delivered' || status === 'returned';
  if (ledgerAmount.abs().lte(TOLERANCE) && !orderAmount.abs().lte(TOLERANCE)) {
    const returning = orderAmount.lt(0);
    if (elsewhere.length > 0) {
      const where = elsewhere.map(dayLabel).join(', ');
      return returning
        ? { code: 'date_moved', text: `The return is dated ${label}, but it was booked on ${where}.` }
        : { code: 'date_moved', text: `Delivery date is ${label}, but its revenue was booked on ${where}.` };
    }
    return returning
      ? { code: 'not_booked', text: `Returned on ${label}, but no return entry exists.` }
      : { code: 'not_booked', text: `Delivered on ${label}, but no revenue entry exists.` };
  }
  if (orderAmount.abs().lte(TOLERANCE) && !ledgerAmount.abs().lte(TOLERANCE)) {
    if (ledgerAmount.gt(0) && !delivered) {
      return { code: 'booked_not_delivered', text: `Revenue was booked on ${label}, but the order is now ${(status ?? 'missing').replace(/_/g, ' ')}.` };
    }
    if (ledgerAmount.gt(0) && deliveryDate && deliveryDate !== day) {
      return { code: 'date_moved', text: `Revenue was booked on ${label}, but the delivery date is now ${dayLabel(deliveryDate)}.` };
    }
    return { code: 'other', text: `The books hold ${Money.formatWithSign(ledgerAmount, currency)} on ${label} that the order does not.` };
  }
  if (!orderAmount.sub(ledgerAmount).abs().lte(TOLERANCE)) {
    return { code: 'amount_differs', text: `Order total is ${Money.formatWithSign(orderAmount, currency)}; the books hold ${Money.formatWithSign(ledgerAmount, currency)}.` };
  }
  return { code: 'other', text: 'The two sides differ for a reason this check cannot name.' };
}

/** The detail of the `ledger_gap` Finding `findingId` of the current tenant. Other types are refused with 400. */
export async function getLedgerGapDetail(findingId: number): Promise<LedgerGapDetail> {
  const tenantId = resolveTenantId();
  const finding = await prisma.finding.findFirst({ where: { id: findingId }, select: { type: true, subjectType: true, subjectId: true } });
  if (!finding) throw new AppError('Finding not found', 404);
  if (finding.type !== 'ledger_gap' || finding.subjectType !== 'day' || !YMD.test(finding.subjectId)) {
    throw new AppError('Only a ledger gap Finding has this detail', 400, 'NOT_A_LEDGER_GAP');
  }
  const day = finding.subjectId;
  const zone = getStoreTimeZone(tenantId);
  const from = startOfDay(day, zone);
  const to = startOfDay(shiftYmd(day, 1), zone);

  const [dayRevenue, ledgerDays, orderSide, entries, currency] = await Promise.all([
    deliveredRevenueByDay(tenantId, from, to),
    ledgerByDay(tenantId, from, to),
    deliveredRevenueByOrder(tenantId, from, to),
    prisma.$queryRaw<EntryRow[]>(Prisma.sql`
      SELECT j.id AS "journalId", j.source_type::text AS "sourceType", j.source_id AS "sourceId", j.description,
             SUM(t.credit_amount - t.debit_amount)::text AS net
      ${REVENUE_ENTRIES(tenantId, Prisma.sql`AND j.entry_date >= ${from} AND j.entry_date < ${to}`)}
      GROUP BY j.id, j.source_type, j.source_id, j.description`),
    currencyOfTenant(tenantId),
  ]);
  const orderRevenue = Money.parse(dayRevenue.find((d) => d.date === day)?.revenue ?? 0);
  const ledgerRevenue = ledgerDays.get(day) ?? Money.ZERO;

  // Ledger side per order, and the entries with no order
  const ledgerSide = new Map<number, Money.Money>();
  const noOrder: EntryRow[] = [];
  for (const e of entries) {
    if (ORDER_SOURCES.includes(e.sourceType) && e.sourceId !== null) {
      ledgerSide.set(e.sourceId, Money.add(ledgerSide.get(e.sourceId) ?? Money.ZERO, e.net));
    } else if (!Money.parse(e.net).abs().lte(TOLERANCE)) {
      noOrder.push(e);
    }
  }

  const differing = [...new Set([...orderSide.keys(), ...ledgerSide.keys()])]
    .filter((id) => !Money.sub(orderSide.get(id) ?? Money.ZERO, ledgerSide.get(id) ?? Money.ZERO).abs().lte(TOLERANCE));

  const [orders, entryDayRows, bookedRows] = differing.length === 0 ? [[], [], []] : await Promise.all([
    prisma.order.findMany({ where: { id: { in: differing } }, select: { id: true, status: true, deliveryDate: true } }),
    prisma.$queryRaw<Array<{ orderId: number; day: string }>>(Prisma.sql`
      SELECT DISTINCT j.source_id AS "orderId", TO_CHAR((j.entry_date AT TIME ZONE 'UTC') AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day
      ${REVENUE_ENTRIES(tenantId, Prisma.sql`AND j.source_type::text IN (${Prisma.join(ORDER_SOURCES)}) AND j.source_id IN (${Prisma.join(differing)})`)}`),
    // A returned order has no deliveryDate; the day it was delivered is its latest `delivered` history row.
    prisma.$queryRaw<Array<{ orderId: number; at: Date }>>(Prisma.sql`
      SELECT h.order_id AS "orderId", MAX(h.created_at) AS at FROM order_history h
      WHERE h.order_id IN (${Prisma.join(differing)}) AND h.status::text = 'delivered' GROUP BY h.order_id`),
  ]);
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const entryDaysOf = new Map<number, string[]>();
  for (const r of entryDayRows) entryDaysOf.set(r.orderId, [...(entryDaysOf.get(r.orderId) ?? []), r.day].sort());
  const bookedAt = new Map(bookedRows.map((r) => [r.orderId, r.at]));

  const lines: LedgerGapLine[] = differing.map((id) => {
    const order = orderById.get(id);
    const orderAmount = orderSide.get(id) ?? Money.ZERO;
    const ledgerAmount = ledgerSide.get(id) ?? Money.ZERO;
    const at = order?.deliveryDate ?? bookedAt.get(id) ?? null;
    const deliveryDate = at ? localDate(at, zone) : null;
    const status = order?.status ?? null;
    const entryDays = entryDaysOf.get(id) ?? [];
    return {
      orderId: id,
      orderRef: formatOrderNumber(id),
      status,
      orderAmount: Money.toApi(orderAmount),
      ledgerAmount: Money.toApi(ledgerAmount),
      difference: Money.toApi(Money.sub(orderAmount, ledgerAmount)),
      deliveryDate,
      ledgerEntryDates: entryDays,
      reason: reasonFor({ orderAmount, ledgerAmount, day, status, deliveryDate, entryDays, currency }),
    };
  });
  for (const e of noOrder) {
    const net = Money.parse(e.net);
    lines.push({
      orderId: null, orderRef: null, status: null,
      orderAmount: Money.toApi(Money.ZERO), ledgerAmount: Money.toApi(net), difference: Money.toApi(Money.sub(Money.ZERO, net)),
      deliveryDate: null, ledgerEntryDates: [day],
      reason: { code: 'no_order', text: `A ledger entry (${e.description}) has no order behind it.` },
    });
  }
  lines.sort((a, b) => Money.compare(Money.parse(b.difference).abs(), Money.parse(a.difference).abs()) || (a.orderId ?? 0) - (b.orderId ?? 0));

  return {
    day, currency,
    orderRevenue: Money.toApi(orderRevenue),
    ledgerRevenue: Money.toApi(ledgerRevenue),
    gap: Money.toApi(Money.sub(orderRevenue, ledgerRevenue)),
    lines,
  };
}
