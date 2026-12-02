/**
 * Delivery partners, read side (M4-T18; F-700, F-701, F-702, F-705, F-715).
 *
 * One list for agents and 3PLs. A partner is a `delivery_agent` user; kind `company` is a 3PL, anything else an agent.
 * Delivered, failed, returned and the success rate count orders CLOSED in the range (kpi/rates `outcomesByPartner`), the
 * same basis as the "Delivered this month" tile. Out now and not yet dispatched are right-now snapshots. Timings come from
 * kpi/partners.ts `partnerRates` (orders placed in the range). The row adds the profile and fee-rule fields.
 *
 * Row identity: assigned = delivered + failed or returned + out now. "Assigned" means dispatched to the partner (F-700):
 * an order the partner holds that has not gone out yet (still confirmed, preparing or ready for pickup)
 * is not in it. `notYetDispatched` shows how many such orders the partner holds, so nothing disappears silently.
 * Cash held is the partner balance (same source as the dashboard cash tile; left out without financial:view); oldest
 * unpaid is the age of the oldest open unpaid delivered order (same filters as Finance aging).
 * A deactivated partner is listed when it has orders placed in the range or orders closed in the range.
 */
import { FailureReason, FeeOutcome, OrderStatus, PartnerDataSource, Prisma, UserKind } from '@prisma/client';
import prisma from '../utils/prisma';
import { withSoftDeleted } from '../utils/prismaExtensions';
import { runInTenant } from '../utils/tenantContext';
import * as Money from '../utils/money';
import { fullName } from '../utils/nameUtils';
import { DELIVERY_SUCCESS_METRIC } from '../config/targetMetrics';
import { DAY_MS } from './kpi/dates';
import { currentFeeRules, storeToday } from './feeRuleService';
import { DEFAULT_SUCCESS_TARGET, coveringTarget } from './kpi/leadership';
import { partnerRates } from './kpi/partners';
import { closedOutcomeResult, DIGITAL, failedIn, outcomesByPartner, rates, ratePercent, returnedIn } from './kpi/rates';
import { cashHeldByPartner, cashHeldByPartners } from './kpi/cash';
import agingService from './agingService';
import { deliveredRevenue } from './kpi/revenue';
import { outForDelivery, waitingToDispatch, WAITING } from './kpi/outcomes';
import { kpiMeta, type KpiResult } from './kpi/types';

export type PartnerType = 'agent' | '3pl';
export type PartnerTypeFilter = PartnerType | 'all';

/** A company is a 3PL; a person (and anything else) is an agent. */
export const partnerTypeOf = (kind: UserKind): PartnerType => (kind === 'company' ? '3pl' : 'agent');

/** Where a partner's numbers come from when it has no profile yet: a person with a login uses the app, a company sends a file (F-700). */
export const defaultDataSource = (kind: UserKind): PartnerDataSource => (kind === 'company' ? 'csv' : 'app');

/** A waiting order older than this many days is marked (F-715, GUESS in the PRD). */
const WAITING_OVERDUE_DAYS = 2;

export type FeeRuleView = Record<FeeOutcome, string | null>;

/** One partner's fee rule as amounts per outcome, the rule in force today; an outcome with no rule is null. */
export const feeRuleView = (rules: Array<{ outcome: FeeOutcome; amount: Prisma.Decimal; validFrom: Date }>, tenantId: string): FeeRuleView => {
  const current = currentFeeRules(rules, storeToday(tenantId));
  return { delivered: null, failed: null, returned: null, ...Object.fromEntries(Object.entries(current).map(([o, r]) => [o, Money.toApi(r.amount)])) };
};

export interface PartnerRow {
  partnerId: number;
  name: string;
  type: PartnerType;
  isActive: boolean;
  isAvailable: boolean;
  isTrial: boolean;
  baseTown: string | null;
  assigned: number;
  delivered: number;
  failed: number;
  returned: number;
  /** failed + returned (the column "Failed or returned"). */
  failedOrReturned: number;
  outNow: number;
  /** Orders the partner holds in a waiting status right now (a live snapshot, like `outNow`, not limited to the period). Not part of `assigned`. */
  notYetDispatched: number;
  deliverySuccessRate: KpiResult<number | null>;
  confirmedToDispatchedDays: number | null;
  dispatchedToDeliveredDays: number | null;
  dataSource: PartnerDataSource;
  daysToPay: number | null;
  /** The partner's fee rule, read from FeeRule (amounts per outcome). Left out for a role that may not see money. */
  feeRule?: FeeRuleView | null;
  /** The delivery fees stamped on the partner's orders in the period (it keeps them from the cash it collects). Left out for a role that may not see money. */
  feesKept?: string;
  /** M5 (F-704). */
  /** Partner balance (the dashboard cash tile's source), a money string. Left out for a role without financial:view. */
  cashHeld?: string | null;
  /** Age in days of the oldest open unpaid delivered order (the Finance aging source). Null when none. */
  oldestUnpaidDays: number | null;
}

export interface PartnerTotal {
  assigned: number;
  delivered: number;
  failed: number;
  returned: number;
  failedOrReturned: number;
  outNow: number;
  notYetDispatched: number;
  deliverySuccessRate: KpiResult<number | null>;
}

export interface PartnerList {
  from: string;
  to: string;
  type: PartnerTypeFilter;
  /** Rows per tab, whatever tab is open: All, Agents, 3PLs. */
  counts: { all: number; agent: number; '3pl': number };
  rows: PartnerRow[];
  total: PartnerTotal;
}

interface ViewOptions {
  /** The caller may see money (financial:view). Fee rules and revenue are left out when false. */
  showMoney: boolean;
}

const sum = (rows: PartnerRow[], pick: (r: PartnerRow) => number) => rows.reduce((s, r) => s + pick(r), 0);

export async function listPartners(
  tenantId: string,
  from: Date,
  to: Date,
  opts: ViewOptions & { type?: PartnerTypeFilter },
): Promise<PartnerList> {
  const type = opts.type ?? 'all';
  const meta = kpiMeta(from, to);
  // Closed in the range (delivered by delivery date, returned by return date, failed by its failure event): the same
  // basis as the "Delivered this month" tile, so the table and the tiles agree. Timings stay on the placed-in-range cohort.
  const successRate = (counts: { delivered: number; failed: number; returned: number }) =>
    closedOutcomeResult('Delivery success rate', 'partner.deliverySuccess.delivery.v1', 'delivery', counts, meta);

  const [rated, users, closedBy, outGroups, waitGroups, feeRules, feeGroups, balances, oldestBy] = await Promise.all([
    partnerRates(tenantId, from, to),
    runInTenant(tenantId, () => withSoftDeleted(() => prisma.user.findMany({
      where: { role: 'delivery_agent', kind: { in: ['person', 'company'] } },
      select: {
        id: true, firstName: true, lastName: true, kind: true, isActive: true, isAvailable: true,
        partnerProfile: { select: { isTrial: true, dataSource: true, daysToPay: true, baseTown: true } },
      },
      orderBy: [{ firstName: 'asc' }, { id: 'asc' }],
    }))),
    outcomesByPartner(tenantId, from, to),
    // Out now is a live count: no date filter
    runInTenant(tenantId, () => prisma.order.groupBy({
      by: ['deliveryAgentId'],
      where: { deletedAt: null, status: 'out_for_delivery', deliveryAgentId: { not: null } },
      _count: { _all: true },
    })),
    // Held by the partner but not sent out yet, right now (same snapshot as "Waiting to dispatch")
    runInTenant(tenantId, () => prisma.order.groupBy({
      by: ['deliveryAgentId'],
      where: { deletedAt: null, status: { in: WAITING }, deliveryAgentId: { not: null } },
      _count: { _all: true },
    })),
    opts.showMoney ? runInTenant(tenantId, () => prisma.feeRule.findMany()) : Promise.resolve([]),
    // Same cohort as partnerRates (orders placed in the range, not digital): the fees the partner keeps from its cash
    opts.showMoney ? runInTenant(tenantId, () => prisma.order.groupBy({
      by: ['deliveryAgentId'],
      where: { deletedAt: null, status: { notIn: DIGITAL }, deliveryAgentId: { not: null }, deliveryFee: { not: null }, createdAt: { gte: from, lt: to } },
      _sum: { deliveryFee: true },
    })) : Promise.resolve([]),
    opts.showMoney ? cashHeldByPartner(tenantId) : Promise.resolve(null),
    runInTenant(tenantId, () => agingService.oldestUnpaidDaysByPartner()),
  ]);

  const ratedBy = new Map(rated.map((r) => [r.partnerId, r]));
  const waitBy = new Map(waitGroups.map((g) => [g.deliveryAgentId as number, g._count._all]));
  const outBy = new Map(outGroups.map((g) => [g.deliveryAgentId as number, g._count._all]));
  const feesBy = new Map(feeGroups.map((g) => [g.deliveryAgentId as number, g._sum.deliveryFee]));
  const rulesBy = new Map<number, typeof feeRules>();
  for (const rule of feeRules) {
    const rows = rulesBy.get(rule.partnerUserId);
    if (rows) rows.push(rule); else rulesBy.set(rule.partnerUserId, [rule]);
  }

  const all: PartnerRow[] = [];
  for (const u of users) {
    const r = ratedBy.get(u.id);
    // A deactivated partner shows only while it still matters: orders in the period, orders out or waiting now, or cash it holds.
    // Every order and every naira on the tiles then sits in a row of the table.
    const closed = closedBy.get(u.id);
    if (!u.isActive && !r && !closed && !outBy.has(u.id) && !waitBy.has(u.id) && !balances?.has(u.id)) continue;

    const delivered = closed?.delivered ?? 0;
    const failed = closed?.failed ?? 0;
    const returned = closed?.returned ?? 0;
    const outNow = outBy.get(u.id) ?? 0;
    const assigned = delivered + failed + returned + outNow;
    const profile = u.partnerProfile;
    all.push({
      partnerId: u.id,
      name: fullName(u),
      type: partnerTypeOf(u.kind),
      isActive: u.isActive,
      isAvailable: u.isAvailable,
      isTrial: profile?.isTrial ?? false,
      baseTown: profile?.baseTown ?? null,
      assigned, delivered, failed, returned, failedOrReturned: failed + returned, outNow,
      notYetDispatched: waitBy.get(u.id) ?? 0,
      deliverySuccessRate: successRate({ delivered, failed, returned }),
      confirmedToDispatchedDays: r?.confirmedToDispatchedDays.value ?? null,
      dispatchedToDeliveredDays: r?.dispatchedToDeliveredDays.value ?? null,
      dataSource: profile?.dataSource ?? defaultDataSource(u.kind),
      daysToPay: profile?.daysToPay ?? null,
      ...(opts.showMoney ? { feeRule: rulesBy.has(u.id) ? feeRuleView(rulesBy.get(u.id)!, tenantId) : null } : {}),
      ...(opts.showMoney ? { feesKept: Money.toApi(Money.orZero(feesBy.get(u.id))) } : {}),
      ...(balances ? { cashHeld: balances.get(u.id) ?? null } : {}),
      oldestUnpaidDays: oldestBy.get(u.id) ?? null,
    });
  }

  const rows = type === 'all' ? all : all.filter((r) => r.type === type);
  const delivered = sum(rows, (r) => r.delivered);
  const failed = sum(rows, (r) => r.failed);
  const returned = sum(rows, (r) => r.returned);
  return {
    from: meta.from,
    to: meta.to,
    type,
    counts: { all: all.length, agent: all.filter((r) => r.type === 'agent').length, '3pl': all.filter((r) => r.type === '3pl').length },
    rows,
    total: {
      assigned: sum(rows, (r) => r.assigned),
      delivered, failed, returned, failedOrReturned: failed + returned,
      outNow: sum(rows, (r) => r.outNow),
      notYetDispatched: sum(rows, (r) => r.notYetDispatched),
      deliverySuccessRate: successRate({ delivered, failed, returned }),
    },
  };
}

export interface PartnerSummary {
  outNow: { orders: number; partners: number };
  waiting: { orders: number; oldestDays: number | null };
  delivered: { orders: number; /** Delivered revenue, left out for a role that may not see money. */ revenue?: string; currency?: string };
  /** Cash still with agents and 3PLs: partner balances above zero, same source as the dashboard tile. Left out for a role that may not see money. */
  cash?: { value: string; currency?: string; partners: number; overdueOrders: number };
  deliverySuccess: { rate: KpiResult<number | null>; target: number; /** Points under the target; negative above it; null with no closed order. */ gapPoints: number | null };
}

/** The five tiles above the partner table (F-701). */
export async function partnerSummary(tenantId: string, from: Date, to: Date, opts: ViewOptions): Promise<PartnerSummary> {
  const [out, waiting, revenue, closedRates, target, cash] = await Promise.all([
    outForDelivery(tenantId),
    waitingToDispatch(tenantId),
    deliveredRevenue(tenantId, from, to),
    // Orders closed in the range, the same basis as the delivered tile and the partner table
    rates(tenantId, from, to, { basis: 'delivery' }),
    runInTenant(tenantId, () => coveringTarget(tenantId, DELIVERY_SUCCESS_METRIC, from)),
    // The dashboard's cash tile: partner balances, right now
    opts.showMoney ? cashHeldByPartners(tenantId) : Promise.resolve(null),
  ]);
  const rate = closedRates.deliverySuccessRate;
  const targetPct = target ? Money.parse(target.value).toNumber() : DEFAULT_SUCCESS_TARGET;
  const value = rate.value;
  return {
    // Orders out with a partner: the sum of the table's Out now column. An order out with no partner is not in a row, so not here.
    outNow: { orders: [...out.byPartner.values()].reduce((a, b) => a + b, 0), partners: out.byPartner.size },
    waiting: { orders: waiting.count.value, oldestDays: waiting.oldestDays },
    delivered: {
      // Delivered in the period by delivery date, non-digital: the same count as the table's Delivered column (not the signed revenue rows)
      orders: Number(closedRates.deliverySuccessRate.detail?.delivered ?? 0),
      ...(opts.showMoney ? { revenue: revenue.total.value, currency: revenue.total.currency } : {}),
    },
    ...(cash ? { cash: { value: cash.value, currency: cash.currency, partners: Number(cash.detail?.partners ?? 0), overdueOrders: Number(cash.detail?.overdueOrders ?? 0) } } : {}),
    deliverySuccess: {
      rate,
      target: targetPct,
      gapPoints: value === null ? null : Money.roundHalfUp(Money.sub(targetPct, value), 1).toNumber(),
    },
  };
}

export interface WaitingOrder {
  orderId: number;
  orderNumber: string | null;
  status: OrderStatus;
  customerName: string;
  region: string | null;
  area: string | null;
  /** Whole days since the order was confirmed (placed, when it was never confirmed). */
  ageDays: number;
  overdue: boolean;
  /** The partner that would take it: the one already assigned, if any. */
  partner: { id: number; name: string } | null;
  total?: string;
}

export interface WaitingList {
  orders: number;
  oldestDays: number | null;
  overdueAfterDays: number;
  list: WaitingOrder[];
}

/** Orders confirmed but not dispatched, oldest first (F-715). */
export async function waitingList(tenantId: string, opts: ViewOptions & { limit?: number }): Promise<WaitingList> {
  const now = Date.now();
  const take = opts.limit ?? 200;
  const where = { deletedAt: null, status: { in: WAITING } };
  const rows = await runInTenant(tenantId, () => prisma.order.findMany({
    where,
    orderBy: [{ confirmedAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
    take,
    select: {
      id: true, externalOrderId: true, status: true, confirmedAt: true, createdAt: true, deliveryState: true, deliveryArea: true, totalAmount: true,
      customer: { select: { firstName: true, lastName: true } },
      deliveryAgent: { select: { id: true, firstName: true, lastName: true } },
    },
  }));
  const ageOf = (o: (typeof rows)[number]) => Math.floor((now - (o.confirmedAt ?? o.createdAt).getTime()) / DAY_MS);
  // A short page is the whole list; only a full page needs a count. The first row is the oldest.
  const orders = rows.length < take ? rows.length : await runInTenant(tenantId, () => prisma.order.count({ where }));
  return {
    orders,
    oldestDays: rows.length > 0 ? ageOf(rows[0]) : null,
    overdueAfterDays: WAITING_OVERDUE_DAYS,
    list: rows.map((o) => {
      const ageDays = ageOf(o);
      return {
        orderId: o.id,
        orderNumber: o.externalOrderId,
        status: o.status,
        customerName: fullName(o.customer),
        region: o.deliveryState,
        area: o.deliveryArea,
        ageDays,
        overdue: ageDays > WAITING_OVERDUE_DAYS,
        partner: o.deliveryAgent ? { id: o.deliveryAgent.id, name: fullName(o.deliveryAgent) } : null,
        ...(opts.showMoney ? { total: Money.toApi(Money.orZero(o.totalAmount)) } : {}),
      };
    }),
  };
}

export interface FailureReasons {
  from: string;
  to: string;
  /** failed_delivery + returned orders closed in the range (failed by its failure event, returned by return date). */
  total: number;
  failed: number;
  returned: number;
  /** The fixed list, in list order, zeros included. A failed order with no reason counts as `other`. */
  reasons: Array<{ reason: FailureReason; count: number; percent: number | null }>;
}

const REASON_ORDER = Object.values(FailureReason);

/** Failed and returned orders by reason, failed and returned counted apart (F-705). Optional filter by partner. */
export async function failureReasonBreakdown(tenantId: string, from: Date, to: Date, partnerId?: number): Promise<FailureReasons> {
  const meta = kpiMeta(from, to);
  const groups = await runInTenant(tenantId, () => prisma.order.groupBy({
    by: ['failureReason', 'status'],
    where: {
      // Closed in the range: the same basis as the partner table and the delivered tile
      OR: [failedIn({ gte: from, lt: to }), returnedIn({ gte: from, lt: to })],
      ...(partnerId !== undefined ? { deliveryAgentId: partnerId } : {}),
    },
    _count: { _all: true },
  }));
  const byReason = new Map<FailureReason, number>(REASON_ORDER.map((r) => [r, 0]));
  let failed = 0;
  let returned = 0;
  for (const g of groups) {
    const reason = g.failureReason ?? 'other';
    byReason.set(reason, (byReason.get(reason) ?? 0) + g._count._all);
    if (g.status === 'returned') returned += g._count._all; else failed += g._count._all;
  }
  const total = failed + returned;
  return {
    from: meta.from,
    to: meta.to,
    total, failed, returned,
    reasons: REASON_ORDER.map((reason) => ({ reason, count: byReason.get(reason)!, percent: ratePercent(byReason.get(reason)!, total) })),
  };
}
