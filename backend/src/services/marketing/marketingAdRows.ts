/**
 * Ad-level numbers for the campaign table (M8b-T10, COD-205): spend from MetaAdSpendDay and real orders by `Order.metaAdId`.
 *
 * Orders in scope: placed in the range (createdAt, store zone), not deleted, not digital. An order belongs to an ad when
 * `metaAdId` matches an ad that has a MetaAdSpendDay row in this tenant (any date); the ad's ad set and campaign come from that row.
 *
 * Unattributed orders (never counted in an ad):
 *   metaAdId is null and (fbc or fbp is set, or utmSource is facebook / fb / ig / instagram / meta, any case)
 *   metaAdId is set but matches no MetaAdSpendDay row of the tenant
 * Call inside the tenant context.
 */
import type { OrderStatus } from '@prisma/client';
import prisma from '../../utils/prisma';
import * as Money from '../../utils/money';
import { resolveTenantId } from '../../utils/tenantContext';
import { DIGITAL, OPEN } from '../kpi/rates';
import { getStoreTimeZone, shiftYmd, startOfDay, utcDateOfYmd } from '../kpi/dates';
import { dayRates, rateKey } from './marketingKpiService';

/** An order with an outcome: delivered, failed delivery, returned or cancelled. */
const FINISHED: OrderStatus[] = ['delivered', 'failed_delivery', 'returned', 'cancelled'];
/** utm_source values that mean the order came from Meta (case-insensitive). */
export const META_UTM_SOURCES = ['facebook', 'fb', 'ig', 'instagram', 'meta'];

export interface OrderCounts {
  /** Finished + open. */
  orders: number;
  delivered: number;
  finished: number;
  open: number;
}

export const noOrders = (): OrderCounts => ({ orders: 0, delivered: 0, finished: 0, open: 0 });

export function addCounts(a: OrderCounts, b: OrderCounts): OrderCounts {
  return { orders: a.orders + b.orders, delivered: a.delivered + b.delivered, finished: a.finished + b.finished, open: a.open + b.open };
}

function countOf(status: OrderStatus, n: number): OrderCounts {
  return {
    orders: n,
    delivered: status === 'delivered' ? n : 0,
    finished: FINISHED.includes(status) ? n : 0,
    open: OPEN.includes(status) ? n : 0,
  };
}

/** One ad over the range. Spend is zero for an ad that has orders in the range but no spend in it. */
export interface AdAcc {
  adAccountId: number;
  campaignId: string;
  campaignName: string;
  adsetId: string;
  adsetName: string;
  adId: string;
  adName: string;
  /** Latest `effective_status` seen in the range, null when none was stored. */
  adStatus: string | null;
  currency: string;
  /** Account currency, all days. */
  original: Money.Money;
  /** Store currency, each day at its own rate (a day with no rate adds nothing, as for campaigns). */
  storeSpend: Money.Money;
  impressions: number;
  linkClicks: number;
  purchases: number;
}

export interface AdLevel {
  ads: Map<string, AdAcc>;
  /** Real orders per ad id (only ads in `ads`). */
  counts: Map<string, OrderCounts>;
  unattributed: OrderCounts;
  /** At least one order in scope (same filters as above) has `metaAdId` set. When false, ad tracking has no data in the range. */
  tracked: boolean;
  /** Ad-level spend in the account currency per `<campaignKey>|<day>`, to subtract from the campaign-level day. */
  adSpendByCampaignDay: Map<string, Money.Money>;
}

export const campaignDayKey = (campaignKey: string, date: Date): string => `${campaignKey}|${date.toISOString().slice(0, 10)}`;

export async function loadAdLevel(range: { from: string; to: string }, store: string): Promise<AdLevel> {
  const tenantId = resolveTenantId();
  const zone = getStoreTimeZone(tenantId);
  const orderScope = {
    tenantId, deletedAt: null, status: { notIn: DIGITAL },
    createdAt: { gte: startOfDay(range.from, zone), lt: startOfDay(shiftYmd(range.to, 1), zone) },
  };

  const [days, byAd, noAd] = await Promise.all([
    prisma.metaAdSpendDay.findMany({
      where: { date: { gte: utcDateOfYmd(range.from), lte: utcDateOfYmd(range.to) } },
      orderBy: { date: 'desc' }, // newest first: the first name and status seen are the current ones
    }),
    prisma.order.groupBy({ by: ['metaAdId', 'status'], where: { ...orderScope, metaAdId: { not: null } }, _count: { _all: true } }),
    prisma.order.groupBy({
      by: ['status'],
      where: {
        ...orderScope, metaAdId: null,
        OR: [
          { fbc: { not: null } }, { fbp: { not: null } },
          ...META_UTM_SOURCES.map((s) => ({ utmSource: { equals: s, mode: 'insensitive' as const } })),
        ],
      },
      _count: { _all: true },
    }),
  ]);

  const rates = await dayRates(days, store);
  const ads = new Map<string, AdAcc>();
  const adSpendByCampaignDay = new Map<string, Money.Money>();
  for (const d of days) {
    const a = ads.get(d.adId) ?? {
      adAccountId: d.adAccountId, campaignId: d.campaignId, campaignName: d.campaignName, adsetId: d.adsetId, adsetName: d.adsetName,
      adId: d.adId, adName: d.adName, adStatus: null, currency: d.currency, original: Money.ZERO, storeSpend: Money.ZERO,
      impressions: 0, linkClicks: 0, purchases: 0,
    };
    a.adStatus ??= d.adStatus;
    a.original = Money.add(a.original, d.spend);
    const rate = rates.get(rateKey(d.currency, d.date));
    if (rate) a.storeSpend = Money.add(a.storeSpend, Money.mul(d.spend, rate));
    a.impressions += d.impressions; a.linkClicks += d.linkClicks; a.purchases += d.purchases;
    ads.set(d.adId, a);
    const k = campaignDayKey(`${d.adAccountId}:${d.campaignId}`, d.date);
    adSpendByCampaignDay.set(k, Money.add(adSpendByCampaignDay.get(k) ?? Money.ZERO, d.spend));
  }

  // An ad with orders in the range but no spend in it: find it in any other day so its orders land in the right ad set and campaign.
  const missing = [...new Set(byAd.map((g) => g.metaAdId!))].filter((id) => !ads.has(id));
  if (missing.length > 0) {
    const others = await prisma.metaAdSpendDay.findMany({ where: { adId: { in: missing } }, orderBy: { date: 'desc' }, distinct: ['adId'] });
    for (const d of others) {
      ads.set(d.adId, {
        adAccountId: d.adAccountId, campaignId: d.campaignId, campaignName: d.campaignName, adsetId: d.adsetId, adsetName: d.adsetName,
        adId: d.adId, adName: d.adName, adStatus: d.adStatus, currency: d.currency, original: Money.ZERO, storeSpend: Money.ZERO,
        impressions: 0, linkClicks: 0, purchases: 0,
      });
    }
  }

  const counts = new Map<string, OrderCounts>();
  let unattributed = noOrders();
  for (const g of byAd) {
    const c = countOf(g.status, g._count._all);
    if (ads.has(g.metaAdId!)) counts.set(g.metaAdId!, addCounts(counts.get(g.metaAdId!) ?? noOrders(), c));
    else unattributed = addCounts(unattributed, c); // the ad id matches no ad row of the tenant
  }
  for (const g of noAd) unattributed = addCounts(unattributed, countOf(g.status, g._count._all));

  return { ads, counts, unattributed, tracked: byAd.length > 0, adSpendByCampaignDay };
}
