/**
 * Marketing funnel and campaign table (M8-T11, COD-73). M11 `marketing_funnel` reads this service.
 *
 * Funnel: Meta numbers (impressions, link clicks, landing page views, checkouts started) from MetaSpendDay, then real CodAdmin
 * orders placed, confirmed and delivered (by createdAt, non-digital). For one product: the campaigns mapped to it, and the
 * orders that hold it. Overall: every campaign (unmapped ones too) and every order.
 *
 * Campaign, ad set and ad status (M8b-T10): from real orders by `Order.metaAdId`, see `orderStatus`. Spend per ad set and ad is
 * from MetaAdSpendDay. Orders with no ad go in the Unattributed row (orders and delivered only, see marketingAdRows.ts); the spend no
 * ad row holds is `unattributedSpend` on its campaign. Campaign spend stays campaign-level, so Total spend = the sum of campaigns.
 * `campaignStatus` keeps the 85% / 100% lines (Winning / On track / Over max CPA); the line is the profit per delivered order.
 * Per campaign: it is tracked when at least one order in the range carries the ID of one of ITS ads. A tracked campaign uses the order
 * rule on the campaign, its ad sets and ads; its cost per delivered and Status use the sum of its ad sets' spend, not the campaign-level
 * spend. An untracked campaign (old orders, ads without the utm_content tag) keeps the Meta-CPA rule and the product cohort lowData
 * on the campaign row, ad set and ad Status is null, and its `statusSource` is 'meta'. The top-level `statusSource` is 'orders'
 * when any campaign is tracked, else 'meta'.
 * Meta CPA = spend / Meta purchases, in the store currency (a column only). Call inside the tenant context.
 */
import prisma from '../../utils/prisma';
import * as Money from '../../utils/money';
import { getCurrency } from '../../utils/currency';
import { resolveTenantId } from '../../utils/tenantContext';
import { CONFIRMED, DIGITAL } from '../kpi/rates';
import { getStoreTimeZone, shiftYmd, startOfDay, utcDateOfYmd } from '../kpi/dates';
import { campaignKey, listCampaigns, resolveProducts } from './campaignMappingService';
import { accountContext, dayRates, effectiveContext, maxCpaRaw, maxCpaView, moneyView, rateKey, spendInRange, type MaxCpa, type MaxCpaRaw, type MoneyView } from './marketingKpiService';
import { addCounts, campaignDayKey, loadAdLevel, noOrders, type AdAcc, type OrderCounts } from './marketingAdRows';

/** A campaign at or under this percent of max CPA is Winning. */
export const WINNING_PERCENT_OF_MAX_CPA = 85;
/** A product with fewer closed orders than this in its cohort shows "low data". */
export const LOW_DATA_CLOSED_ORDERS = 30;
export const META_PURCHASES_LABEL = 'Meta purchases';

export type CampaignStatus = 'Paused' | 'Not mapped' | 'Winning' | 'On track' | 'Over max CPA';

/** Pure status rule. `max` is the unrounded store-currency max CPA, null when it is not available. */
export function campaignStatus(input: { paused: boolean; hasProduct: boolean; max: Money.MoneyInput | null; cpa: Money.MoneyInput | null; spend: Money.MoneyInput }): CampaignStatus | null {
  if (input.paused) return 'Paused';
  if (!input.hasProduct) return 'Not mapped';
  if (input.max === null) return null;
  if (input.cpa === null) return Money.parse(input.spend).gt(0) ? 'Over max CPA' : null;
  if (Money.compare(input.cpa, Money.mul(input.max, Money.div(WINNING_PERCENT_OF_MAX_CPA, 100))) <= 0) return 'Winning';
  return Money.compare(input.cpa, input.max) <= 0 ? 'On track' : 'Over max CPA';
}

// ---------------------------------------------------------------------------------------------
// Funnel
// ---------------------------------------------------------------------------------------------

export interface Funnel {
  from: string;
  to: string;
  productId: number | null;
  impressions: number;
  linkClicks: number;
  landingPageViews: number;
  checkoutsStarted: number;
  ordersPlaced: number;
  confirmed: number;
  delivered: number;
}

const spendDaysOf = (range: { from: string; to: string }) => prisma.metaSpendDay.findMany({
  where: { date: { gte: utcDateOfYmd(range.from), lte: utcDateOfYmd(range.to) } },
  orderBy: { date: 'desc' }, // newest first: the first status seen is the latest
});

export async function funnel(input: { from: string; to: string; productId?: number }): Promise<Funnel> {
  const tenantId = resolveTenantId();
  const zone = getStoreTimeZone(tenantId);
  const { productId } = input;
  const days = await spendDaysOf(input);
  let rows = days;
  if (productId !== undefined) {
    const refs = [...new Map(days.map((d) => [campaignKey(d.adAccountId, d.campaignId), d])).values()];
    const products = await resolveProducts(refs);
    rows = days.filter((d) => products.get(campaignKey(d.adAccountId, d.campaignId))?.productId === productId);
  }
  const sum = (pick: (d: (typeof days)[number]) => number) => rows.reduce((n, d) => n + pick(d), 0);

  const byStatus = await prisma.order.groupBy({
    by: ['status'],
    where: {
      tenantId, deletedAt: null, status: { notIn: DIGITAL },
      createdAt: { gte: startOfDay(input.from, zone), lt: startOfDay(shiftYmd(input.to, 1), zone) },
      ...(productId !== undefined ? { orderItems: { some: { productId } } } : {}),
    },
    _count: { _all: true },
  });
  const count = (statuses: string[]) => byStatus.filter((g) => statuses.includes(g.status)).reduce((n, g) => n + g._count._all, 0);
  return {
    from: input.from, to: input.to, productId: productId ?? null,
    impressions: sum((d) => d.impressions), linkClicks: sum((d) => d.linkClicks),
    landingPageViews: sum((d) => d.landingPageViews), checkoutsStarted: sum((d) => d.checkoutsStarted),
    ordersPlaced: count(byStatus.map((g) => g.status)), confirmed: count(CONFIRMED), delivered: count(['delivered']),
  };
}

// ---------------------------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------------------------

/** Where Status comes from: real orders by ad ID, or (no order carries an ad ID of the campaign) the Meta CPA. */
export type StatusSource = 'orders' | 'meta';

/** Fields every level (campaign, ad set, ad) shows. Spend and the Meta numbers are in the table's own level. */
export interface PerformanceRowBase {
  spend: MoneyView;
  impressions: number;
  linkClicks: number;
  purchases: number;
  /** Spend / Meta purchases. Null with no purchase. */
  cpa: MoneyView | null;
  /** Meta purchases x the product's order-to-cash yield, 1 dp. Null when the product has no yield. */
  projectedDelivered: number | null;
  projectedDeliveredLabel: typeof META_PURCHASES_LABEL;
  /** The max CPA of the campaign's product (the same on every level). */
  maxCpa: MaxCpa | null;
  /** Real CodAdmin orders of the row: placed in the range, matched by `Order.metaAdId`. */
  orders: number;
  delivered: number;
  /** Spend / expected delivered (delivered + open orders x yield). Null when nothing is expected. */
  costPerDelivered: MoneyView | null;
  /** From real orders (see `orderStatus`). */
  status: CampaignStatus | null;
  /** The row has fewer than 30 finished orders, so the product yield is used. */
  lowData: boolean;
}

export interface AdRow extends PerformanceRowBase {
  adId: string;
  adName: string;
  /** Latest Meta effective status in the range, null when none is stored. */
  adStatus: string | null;
}

export interface AdsetRow extends PerformanceRowBase {
  adsetId: string;
  adsetName: string;
  ads: AdRow[];
}

export interface CampaignPerformanceRow extends PerformanceRowBase {
  adAccountId: number;
  campaignId: string;
  campaignName: string;
  /** `via`: 'campaign' = a one-off pick, 'prefix' = a name rule. */
  product: { id: number; name: string; archived: boolean; via: 'campaign' | 'prefix' } | null;
  landingPageViews: number;
  checkoutsStarted: number;
  /** The part of `spend` that no ad row holds (campaign-level spend minus ad-level spend, per day, never below 0). */
  unattributedSpend: MoneyView;
  /** 'orders' when an order in the range carries the ID of one of this campaign's ads, else 'meta' (Status is the Meta CPA rule). */
  statusSource: StatusSource;
  adsets: AdsetRow[];
}

/** Orders from Meta with no ad ID. It holds no spend: the spend no ad row holds is on each campaign (`unattributedSpend`). */
export interface UnattributedRow {
  /** Always zero. */
  spend: MoneyView;
  orders: number;
  delivered: number;
  /** Always null (no spend). */
  costPerDelivered: MoneyView | null;
  lowData: boolean;
}

export interface CampaignTotals {
  /** Every campaign, ad-level or not: the sum of the campaign rows. */
  spend: MoneyView;
  impressions: number;
  linkClicks: number;
  landingPageViews: number;
  checkoutsStarted: number;
  purchases: number;
  cpa: MoneyView | null;
  projectedDelivered: number;
  projectedDeliveredLabel: typeof META_PURCHASES_LABEL;
  /** Campaign orders plus Unattributed orders. */
  orders: number;
  delivered: number;
  /** Spend / delivered (actual). Null with no delivered order. */
  costPerDelivered: MoneyView | null;
}

/** A store-currency amount with the figure in the campaign's own currency when that differs. */
function view(store: Money.Money, original: Money.Money, currency: string, storeCurrency: string): MoneyView {
  const same = currency === storeCurrency;
  return { store: Money.toApi(store), account: same ? null : Money.toApi(original), accountCurrency: same ? null : currency, rate: null, rateDate: null };
}

/** Rows with fewer finished orders than this use the product yield. */
export const LOW_DATA_FINISHED_ORDERS = 30;

/**
 * Status of a row from real orders (M8b-T10, COD-205). All three levels use it.
 *   paused                                     Paused
 *   no product                                 Not mapped
 *   profit per delivered order P not available null
 *   row yield = delivered / finished orders; under 30 finished orders: the product yield, and lowData
 *   expected delivered = delivered + open orders x yield
 *   cost per delivered = spend / expected delivered
 *   <= 85% of P Winning, <= P On track, above P Over max CPA, spend with nothing expected Over max CPA
 * `profit` and `spend` are in the store currency, `productYieldPct` is a percent (null when the product has none).
 */
export function orderStatus(input: {
  paused: boolean; hasProduct: boolean; profit: Money.MoneyInput | null; productYieldPct: number | null;
  spend: Money.MoneyInput; counts: OrderCounts;
}): { status: CampaignStatus | null; lowData: boolean; expectedDelivered: Money.Money | null; costPerDelivered: Money.Money | null } {
  const { counts } = input;
  const lowData = counts.finished < LOW_DATA_FINISHED_ORDERS;
  const yieldFraction = !lowData ? Money.div(counts.delivered, counts.finished) : input.productYieldPct !== null ? Money.div(input.productYieldPct, 100) : null;
  const expectedDelivered = yieldFraction !== null ? Money.add(counts.delivered, Money.mul(counts.open, yieldFraction)) : null;
  const costPerDelivered = expectedDelivered && expectedDelivered.gt(0) ? Money.div(input.spend, expectedDelivered) : null;
  // `campaignStatus` holds the 85% / 100% lines; the line to compare with is P, not the max CPA.
  const status = campaignStatus({ paused: input.paused, hasProduct: input.hasProduct, max: input.profit, cpa: costPerDelivered, spend: input.spend });
  return { status, lowData, expectedDelivered, costPerDelivered };
}

/** The campaign rows and totals, with the max CPA of each mapped product and the account context they were built with. */
async function campaignData(input: { from: string; to: string }) {
  const store = await getCurrency();
  const [baseList, days, spotCtx, spent, adLevel] = await Promise.all([
    listCampaigns(input), spendDaysOf(input), accountContext(input.to), spendInRange(input, store), loadAdLevel(input, store),
  ]);
  // The rate the range really used (account total / store total), the same one the tiles show.
  const ctx = effectiveContext(spotCtx, spent);
  const rates = await dayRates(days, store);

  // A campaign that has orders in the range through its ads but no spend in it still gets a row (zero spend), so no order is lost.
  const adsByCampaign = new Map<string, AdAcc[]>();
  for (const ad of adLevel.ads.values()) {
    const key = campaignKey(ad.adAccountId, ad.campaignId);
    const inCampaign = adsByCampaign.get(key);
    if (inCampaign) inCampaign.push(ad);
    else adsByCampaign.set(key, [ad]);
  }
  const listed = new Set(baseList.map((c) => campaignKey(c.adAccountId, c.campaignId)));
  const extra = [...adsByCampaign].filter(([key, ads]) => !listed.has(key) && ads.some((a) => (adLevel.counts.get(a.adId)?.orders ?? 0) > 0)).map(([, ads]) => ads[0]);
  const extraProducts = await resolveProducts(extra);
  const list = [
    ...baseList,
    ...extra.map((a) => {
      const product = extraProducts.get(campaignKey(a.adAccountId, a.campaignId)) ?? null;
      return { adAccountId: a.adAccountId, campaignId: a.campaignId, campaignName: a.campaignName, currency: a.currency, spend: '0', mapped: product !== null, product };
    }),
  ];

  // Per campaign: Meta counts, spend in the store currency (each day at its own rate), the latest Meta status, and the spend no ad row holds
  type Acc = {
    storeSpend: Money.Money; impressions: number; linkClicks: number; landingPageViews: number; checkoutsStarted: number; purchases: number;
    metaStatus: string | null; leftStore: Money.Money; leftOriginal: Money.Money;
  };
  const newAcc = (): Acc => ({
    storeSpend: Money.ZERO, impressions: 0, linkClicks: 0, landingPageViews: 0, checkoutsStarted: 0, purchases: 0, metaStatus: null,
    leftStore: Money.ZERO, leftOriginal: Money.ZERO,
  });
  const acc = new Map<string, Acc>();
  for (const d of days) { // newest first
    const key = campaignKey(d.adAccountId, d.campaignId);
    const a = acc.get(key) ?? newAcc();
    const rate = rates.get(rateKey(d.currency, d.date));
    if (rate) a.storeSpend = Money.add(a.storeSpend, Money.mul(d.spend, rate));
    a.impressions += d.impressions; a.linkClicks += d.linkClicks; a.landingPageViews += d.landingPageViews;
    a.checkoutsStarted += d.checkoutsStarted; a.purchases += d.purchases;
    a.metaStatus ??= d.campaignStatus;
    // Spend the ad rows do not hold: that day's campaign spend minus that day's ad spend, never below 0
    const held = adLevel.adSpendByCampaignDay.get(campaignDayKey(key, d.date)) ?? Money.ZERO;
    const left = Money.sub(d.spend, held);
    if (left.gt(0)) {
      a.leftOriginal = Money.add(a.leftOriginal, left);
      if (rate) a.leftStore = Money.add(a.leftStore, Money.mul(left, rate));
    }
    acc.set(key, a);
  }

  const productIds = [...new Set(list.flatMap((c) => (c.product ? [c.product.productId] : [])))];
  const maxByProduct = new Map(await Promise.all(productIds.map(async (id) => [id, await maxCpaRaw({ to: input.to, productId: id })] as const)));

  /** The columns every level shares. `meta` is the level's Meta spend and counts; `counts` its real orders. */
  const levelFields = (
    meta: { storeSpend: Money.Money; original: Money.Money; currency: string; impressions: number; linkClicks: number; purchases: number },
    counts: OrderCounts, max: MaxCpaRaw | null, hasProduct: boolean, paused: boolean,
    /** Spend for cost per delivered and Status when it is not the level's own spend (a tracked campaign: its ad sets' spend). */
    ruleSpend?: { storeSpend: Money.Money; original: Money.Money },
    /** False for an ad or ad set of an untracked campaign: its Status is null. */
    tracked = true,
  ): PerformanceRowBase => {
    const cpaStore = meta.purchases > 0 ? Money.div(meta.storeSpend, meta.purchases) : null;
    const rs = ruleSpend ?? meta;
    const r = orderStatus({ paused, hasProduct, profit: max?.profit ?? null, productYieldPct: max?.yieldPct ?? null, spend: rs.storeSpend, counts });
    return {
      spend: view(meta.storeSpend, meta.original, meta.currency, store),
      impressions: meta.impressions, linkClicks: meta.linkClicks, purchases: meta.purchases,
      cpa: cpaStore ? view(cpaStore, Money.div(meta.original, meta.purchases), meta.currency, store) : null,
      projectedDelivered: max?.yieldPct != null ? Money.roundHalfUp(Money.mul(meta.purchases, Money.div(max.yieldPct, 100)), 1).toNumber() : null,
      projectedDeliveredLabel: META_PURCHASES_LABEL,
      maxCpa: max ? maxCpaView(max, ctx) : null,
      orders: counts.orders, delivered: counts.delivered,
      costPerDelivered: r.costPerDelivered && r.expectedDelivered ? view(r.costPerDelivered, Money.div(rs.original, r.expectedDelivered), meta.currency, store) : null,
      status: tracked ? r.status : null,
      lowData: r.lowData,
    };
  };
  const sumCounts = (ads: AdAcc[]) => ads.reduce((n, a) => addCounts(n, adLevel.counts.get(a.adId) ?? noOrders()), noOrders());
  const byAmount = <T extends { spend: MoneyView }>(x: T, y: T) => Money.compare(y.spend.store, x.spend.store);
  const isPaused = (status: string | null) => status !== null && status !== 'ACTIVE';

  const rows: CampaignPerformanceRow[] = list.map((c) => {
    const key = campaignKey(c.adAccountId, c.campaignId);
    const a = acc.get(key) ?? newAcc();
    const max = c.product ? maxByProduct.get(c.product.productId)! : null;
    const campaignPaused = isPaused(a.metaStatus);
    const metaCpa = a.purchases > 0 ? Money.div(a.storeSpend, a.purchases) : null;
    const hasProduct = c.product !== null;
    const campaignAds = adsByCampaign.get(key) ?? [];
    // Tracked: an order in the range carries the ID of one of this campaign's ads
    const tracked = sumCounts(campaignAds).orders > 0;

    // Ad sets and ads. A row is Paused when the campaign is, or (ad) its own status is not ACTIVE, or (ad set) none of its ads with a status is ACTIVE.
    const byAdset = new Map<string, AdAcc[]>();
    for (const ad of campaignAds) {
      const inAdset = byAdset.get(ad.adsetId);
      if (inAdset) inAdset.push(ad);
      else byAdset.set(ad.adsetId, [ad]);
    }
    const adsets: AdsetRow[] = [...byAdset.values()].map((ads) => {
      const adRows: AdRow[] = ads.map((ad) => ({
        adId: ad.adId, adName: ad.adName, adStatus: ad.adStatus,
        ...levelFields(ad, adLevel.counts.get(ad.adId) ?? noOrders(), max, hasProduct, campaignPaused || isPaused(ad.adStatus), undefined, tracked),
      })).sort(byAmount);
      const known = ads.filter((ad) => ad.adStatus !== null);
      const adsetPaused = campaignPaused || (known.length > 0 && known.every((ad) => isPaused(ad.adStatus)));
      const sumOf = (pick: (ad: AdAcc) => number) => ads.reduce((n, ad) => n + pick(ad), 0);
      return {
        adsetId: ads[0].adsetId, adsetName: ads[0].adsetName,
        ...levelFields({
          storeSpend: Money.sum(ads.map((ad) => ad.storeSpend)), original: Money.sum(ads.map((ad) => ad.original)), currency: ads[0].currency,
          impressions: sumOf((ad) => ad.impressions), linkClicks: sumOf((ad) => ad.linkClicks), purchases: sumOf((ad) => ad.purchases),
        }, sumCounts(ads), max, hasProduct, adsetPaused, undefined, tracked),
        ads: adRows,
      };
    }).sort(byAmount);

    return {
      adAccountId: c.adAccountId, campaignId: c.campaignId, campaignName: c.campaignName,
      product: c.product ? { id: c.product.productId, name: c.product.productName, archived: c.product.archived, via: c.product.via } : null,
      landingPageViews: a.landingPageViews, checkoutsStarted: a.checkoutsStarted,
      ...levelFields(
        { storeSpend: a.storeSpend, original: Money.parse(c.spend), currency: c.currency, impressions: a.impressions, linkClicks: a.linkClicks, purchases: a.purchases },
        sumCounts(campaignAds), max, hasProduct, campaignPaused,
        // Tracked: cost per delivered and Status use the ad-level spend (the sum of the ad sets), not the campaign-level spend
        tracked ? { storeSpend: Money.sum(campaignAds.map((ad) => ad.storeSpend)), original: Money.sum(campaignAds.map((ad) => ad.original)) } : undefined,
      ),
      // No order carries an ad ID of this campaign: the Meta-CPA rule and the product cohort size, as before M8b-T10
      ...(tracked ? {} : {
        status: campaignStatus({ paused: campaignPaused, hasProduct, max: max?.max ?? null, cpa: metaCpa, spend: a.storeSpend }),
        lowData: max ? max.closedOrders < LOW_DATA_CLOSED_ORDERS : false,
      }),
      unattributedSpend: view(a.leftStore, a.leftOriginal, c.currency, store),
      statusSource: (tracked ? 'orders' : 'meta') as StatusSource,
      adsets,
    };
  });

  const total = (pick: (a: Acc) => number) => [...acc.values()].reduce((n, a) => n + pick(a), 0);
  const storeSpend = Money.sum([...acc.values()].map((a) => a.storeSpend));
  const purchases = total((a) => a.purchases);
  const originals = new Set(list.map((c) => c.currency));
  const oneCurrency = originals.size === 1 ? [...originals][0] : store;
  const originalSum = Money.sum(list.map((c) => c.spend));
  const campaignOrders = rows.reduce((n, r) => ({ orders: n.orders + r.orders, delivered: n.delivered + r.delivered }), { orders: 0, delivered: 0 });
  const allOrders = campaignOrders.orders + adLevel.unattributed.orders;
  const allDelivered = campaignOrders.delivered + adLevel.unattributed.delivered;
  const totals: CampaignTotals = {
    spend: view(storeSpend, originalSum, oneCurrency, store),
    impressions: total((a) => a.impressions), linkClicks: total((a) => a.linkClicks), landingPageViews: total((a) => a.landingPageViews),
    checkoutsStarted: total((a) => a.checkoutsStarted), purchases,
    cpa: purchases > 0 ? view(Money.div(storeSpend, purchases), Money.div(originalSum, purchases), oneCurrency, store) : null,
    projectedDelivered: Money.sum(rows.map((r) => r.projectedDelivered ?? 0)).toNumber(),
    projectedDeliveredLabel: META_PURCHASES_LABEL,
    orders: allOrders, delivered: allDelivered,
    costPerDelivered: allDelivered > 0 ? view(Money.div(storeSpend, allDelivered), Money.div(originalSum, allDelivered), oneCurrency, store) : null,
  };

  const u = adLevel.unattributed;
  const unattributed: UnattributedRow = {
    spend: view(Money.ZERO, Money.ZERO, oneCurrency, store),
    orders: u.orders, delivered: u.delivered,
    costPerDelivered: null,
    lowData: u.finished < LOW_DATA_FINISHED_ORDERS,
  };
  return { rows, totals, unattributed, statusSource: (rows.some((r) => r.statusSource === 'orders') ? 'orders' : 'meta') as StatusSource, maxByProduct, ctx };
}

export async function campaigns(input: { from: string; to: string }): Promise<{ campaigns: CampaignPerformanceRow[]; totals: CampaignTotals; unattributed: UnattributedRow; statusSource: StatusSource }> {
  const { rows, totals, unattributed, statusSource } = await campaignData(input);
  return { campaigns: rows, totals, unattributed, statusSource };
}

// ---------------------------------------------------------------------------------------------
// Products (M8-T14)
// ---------------------------------------------------------------------------------------------

export interface ProductPerformanceRow {
  product: { id: number; name: string; archived: boolean };
  /** Store spend of the product's campaigns in the range. */
  spend: MoneyView;
  purchases: number;
  ordersPlaced: number;
  confirmed: number;
  delivered: number;
  /** Order-to-cash yield percent of the product cohort (also in maxCpa). */
  yieldPct: number | null;
  maxCpa: MaxCpa;
  /** Spend / orders placed, store currency. Null with no placed order. */
  costPerPlaced: MoneyView | null;
  lowData: boolean;
}

/** One row per product that has a mapped campaign in the range. Reuses campaignData(), funnel() and maxCpaView(); no new math. */
export async function products(input: { from: string; to: string }): Promise<{ products: ProductPerformanceRow[] }> {
  const { rows, maxByProduct, ctx } = await campaignData(input);
  const byProduct = new Map<number, { product: NonNullable<CampaignPerformanceRow['product']>; rows: CampaignPerformanceRow[] }>();
  for (const r of rows) {
    if (!r.product) continue;
    const entry = byProduct.get(r.product.id) ?? { product: r.product, rows: [] };
    entry.rows.push(r);
    byProduct.set(r.product.id, entry);
  }
  const out = await Promise.all([...byProduct.values()].map(async ({ product, rows: rs }) => {
    const f = await funnel({ ...input, productId: product.id });
    const max = maxCpaView(maxByProduct.get(product.id)!, ctx);
    const storeSpend = Money.sum(rs.map((r) => r.spend.store));
    // The account figure shows only when every campaign has one in the same currency
    const currencies = new Set(rs.map((r) => r.spend.accountCurrency));
    const oneAccountCurrency = currencies.size === 1 && !currencies.has(null);
    const spend: MoneyView = {
      store: Money.toApi(storeSpend),
      account: oneAccountCurrency ? Money.toApi(Money.sum(rs.map((r) => r.spend.account!))) : null,
      accountCurrency: oneAccountCurrency ? [...currencies][0] : null,
      rate: null, rateDate: null,
    };
    return {
      product: { id: product.id, name: product.name, archived: product.archived },
      spend,
      purchases: rs.reduce((n, r) => n + r.purchases, 0),
      ordersPlaced: f.ordersPlaced, confirmed: f.confirmed, delivered: f.delivered,
      yieldPct: max.yieldPct,
      maxCpa: max,
      costPerPlaced: f.ordersPlaced > 0
        ? moneyView(Money.div(storeSpend, f.ordersPlaced), ctx, spend.account !== null ? { account: Money.div(spend.account, f.ordersPlaced) } : {})
        : null,
      lowData: max.closedOrders < LOW_DATA_CLOSED_ORDERS,
    };
  }));
  return { products: out.sort((x, y) => Money.compare(y.spend.store, x.spend.store)) };
}
