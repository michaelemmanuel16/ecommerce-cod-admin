/**
 * M8b-T10 (COD-205): campaign > ad set > ad rows with real orders, the Unattributed row and the order-based status.
 * GHS store, GHS ad account (no FX). Product P: cohort 33 delivered / 40 failed / 26 cancelled, so yield 33.3% and
 * profit per delivered order GH₵185 (Winning <= 157.25, On track <= 185). Range 2026-11-01 to 2026-11-10.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import request from 'supertest';
import '../mocks/logger.mock';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { mkCustomer } from './helpers/settlementFixtures';
import { utcDateOfYmd } from '../../services/kpi/dates';
import { campaigns } from '../../services/marketing/marketingFunnelService';
import { at, mkProduct, seedOrders } from './helpers/marketingFixtures';

jest.setTimeout(240_000);

let a: string;
let b: string;
let ownerA: { id: number; token: string };
let acctA: number;
let custA: number;
let custB: number;

const R = { from: '2026-11-01', to: '2026-11-10' };
const inA = <T>(fn: () => Promise<T>) => runInTenant(a, fn);
const mkAccount = (tenantId: string, accountId: string) => prismaBase.metaAdAccount.create({ data: { accountId, name: accountId, currency: 'GHS', timezone: 'UTC', accessToken: 'x', tenantId } }).then((x) => x.id);

type AdSeed = { id: string; spend: number; adset: string; adsetName?: string; purchases?: number; adStatus?: string | null; date?: string };
const adRow = (tenantId: string, adAccountId: number, campaign: string, ad: AdSeed) => prismaBase.metaAdSpendDay.create({
  data: {
    tenantId, adAccountId, campaignId: campaign, campaignName: campaign, adsetId: ad.adset, adsetName: ad.adsetName ?? ad.adset,
    adId: ad.id, adName: `name_${ad.id}`, adStatus: ad.adStatus === undefined ? 'ACTIVE' : ad.adStatus, date: utcDateOfYmd(ad.date ?? '2026-11-02'), currency: 'GHS',
    spend: ad.spend, impressions: 100, linkClicks: 10, purchases: ad.purchases ?? 0, pulledAt: new Date(),
  },
});
const campaignRow = (tenantId: string, adAccountId: number, campaign: string, spend: number, campaignStatus = 'ACTIVE') => prismaBase.metaSpendDay.create({
  data: { tenantId, adAccountId, campaignId: campaign, campaignName: campaign, date: utcDateOfYmd('2026-11-02'), currency: 'GHS', spend, impressions: 1000, linkClicks: 100, purchases: 5, campaignStatus, pulledAt: new Date() },
});
type Status = 'delivered' | 'failed_delivery' | 'pending_confirmation' | 'cancelled' | 'returned';
const orders = (tenantId: string, customerId: number, adId: string | null, status: Status, count: number, extra: Record<string, unknown> = {}) => prismaBase.order.createMany({
  data: Array.from({ length: count }, () => ({
    tenantId, customerId, status, subtotal: 249, totalAmount: 249, codAmount: 249, createdAt: at('2026-11-04'), metaAdId: adId, ...extra,
  })),
});

beforeAll(async () => {
  a = (await createTenant('Mkt Ads A', { currency: 'GHS' })).id;
  b = (await createTenant('Mkt Ads B', { currency: 'GHS' })).id;
  await Promise.all([seedTenantDefaults(a), seedTenantDefaults(b)]);
  ownerA = await mkUser(a, 'adsOwnerA', 'super_admin');
  [custA, custB] = await Promise.all([mkCustomer(a, '+233241300001'), mkCustomer(b, '+233241300002')]);
  const p = await mkProduct(a, 'AdsP', 10);
  [acctA] = await Promise.all([mkAccount(a, 'act_ads_a')]);
  const acctB = await mkAccount(b, 'act_ads_b');
  await prismaBase.metaCampaignMapping.create({ data: { kind: 'prefix', prefix: 'MG_', productId: p, tenantId: a } }); // XX_ has no rule: Not mapped

  // Product cohort (range ending 2026-11-10 uses 2026-07-14 to 2026-10-11)
  await seedOrders(a, custA, p, '2026-09-01', 'delivered', 33);
  await seedOrders(a, custA, p, '2026-09-02', 'failed_delivery', 40);
  await seedOrders(a, custA, p, '2026-09-03', 'cancelled', 26);

  // MG_A: ad set S1 (AD1, AD2), ad set S2 (AD3, AD4). Ads hold 4300; the campaign-level row says 4400, so 100 is unattributed.
  await campaignRow(a, acctA, 'MG_A', 4400);
  await adRow(a, acctA, 'MG_A', { id: '1001', adset: 'S1', spend: 3000 });
  await adRow(a, acctA, 'MG_A', { id: '1002', adset: 'S1', spend: 700 });
  await adRow(a, acctA, 'MG_A', { id: '1003', adset: 'S2', spend: 400 });
  await adRow(a, acctA, 'MG_A', { id: '1004', adset: 'S2', spend: 200, purchases: 50 }); // Meta CPA 4: looks great, 1 delivered
  await orders(a, custA, '1001', 'delivered', 20); await orders(a, custA, '1001', 'failed_delivery', 10); await orders(a, custA, '1001', 'pending_confirmation', 3);
  await orders(a, custA, '1002', 'delivered', 2); await orders(a, custA, '1002', 'failed_delivery', 1); await orders(a, custA, '1002', 'pending_confirmation', 6);
  await orders(a, custA, '1004', 'delivered', 1);

  // MG_B: campaign paused in Meta. MG_D: campaign active, its only ad is paused. XX_C: no product.
  await campaignRow(a, acctA, 'MG_B', 1000, 'PAUSED'); await adRow(a, acctA, 'MG_B', { id: '2001', adset: 'S3', spend: 1000 }); await orders(a, custA, '2001', 'delivered', 5);
  await campaignRow(a, acctA, 'MG_D', 600); await adRow(a, acctA, 'MG_D', { id: '3001', adset: 'S5', spend: 600, adStatus: 'ADSET_PAUSED' }); await orders(a, custA, '3001', 'delivered', 2);
  await campaignRow(a, acctA, 'XX_C', 800); await adRow(a, acctA, 'XX_C', { id: '4001', adset: 'S6', spend: 800 }); await orders(a, custA, '4001', 'delivered', 3);

  // MG_F: spend only before the range, 2 delivered orders in the range: a zero-spend row, no order lost
  await adRow(a, acctA, 'MG_F', { id: '5001', adset: 'S7', spend: 50, date: '2026-10-20' });
  await orders(a, custA, '5001', 'delivered', 2);

  // Unattributed: fbc set, fbp set, utm source facebook in any case, an ad ID no ad row holds
  await orders(a, custA, null, 'delivered', 1, { fbc: 'fb.1.1.abc' });
  await orders(a, custA, null, 'pending_confirmation', 1, { fbp: 'fb.1.1.def' });
  await orders(a, custA, null, 'delivered', 1, { utmSource: 'FaceBook' });
  await orders(a, custA, '999000111', 'pending_confirmation', 1);
  // Not counted anywhere: no Meta sign, another source, deleted, digital, outside the range, an ad of another tenant
  await orders(a, custA, null, 'delivered', 4);
  await orders(a, custA, null, 'delivered', 1, { utmSource: 'google' });
  await orders(a, custA, '1001', 'delivered', 1, { deletedAt: new Date() });
  await orders(a, custA, '1001', 'delivered', 1, { createdAt: at('2026-10-30') });
  await prismaBase.order.create({ data: { tenantId: a, customerId: custA, status: 'digital_delivered', subtotal: 5, totalAmount: 5, codAmount: 0, createdAt: at('2026-11-04'), metaAdId: '1001' } });

  // Tenant B: its own ad, with orders, never shown to A
  await campaignRow(b, acctB, 'MG_secretB', 7777); await adRow(b, acctB, 'MG_secretB', { id: '8001', adset: 'SB', spend: 7777 });
  await orders(b, custB, '8001', 'delivered', 3);
  await orders(b, custB, '1001', 'delivered', 2); // the same ad ID as one of A's, but B has no such ad row: B's unattributed
});

afterAll(async () => {
  await prismaBase.metaCampaignMapping.deleteMany({ where: { tenantId: { in: [a, b] } } });
  await prismaBase.metaAdSpendDay.deleteMany({ where: { tenantId: { in: [a, b] } } });
  await prismaBase.metaSpendDay.deleteMany({ where: { tenantId: { in: [a, b] } } });
  await prismaBase.metaAdAccount.deleteMany({ where: { tenantId: { in: [a, b] } } });
  await deleteTenantRows([a, b]);
  await prismaBase.$disconnect();
});

const num = (v: { store: string }) => Number(v.store);

describe('campaign rows with ad sets, ads and real orders', () => {
  const find = (rows: any[], key: string, value: string) => rows.find((r) => r[key] === value);
  const get = async () => inA(() => campaigns(R));

  it('ads sum to ad sets, ad sets plus the campaign\'s no-ad-level spend sum to the campaign, campaigns sum to the total spend, and campaigns plus Unattributed equal the total orders', async () => {
    const { campaigns: rows, totals, unattributed } = await get();
    let campaignSpendTotal = 0;
    let orderTotal = 0;
    let deliveredTotal = 0;
    for (const c of rows) {
      for (const s of c.adsets) {
        expect(num(s.spend)).toBeCloseTo(s.ads.reduce((n: number, ad: any) => n + num(ad.spend), 0), 2);
        expect(s.orders).toBe(s.ads.reduce((n: number, ad: any) => n + ad.orders, 0));
        expect(s.delivered).toBe(s.ads.reduce((n: number, ad: any) => n + ad.delivered, 0));
        expect(s.purchases).toBe(s.ads.reduce((n: number, ad: any) => n + ad.purchases, 0));
      }
      const adsetSpend = c.adsets.reduce((n: number, s: any) => n + num(s.spend), 0);
      expect(adsetSpend + num(c.unattributedSpend)).toBeCloseTo(num(c.spend), 2); // the campaign-level spend = what its ads hold + what no ad holds
      expect(c.orders).toBe(c.adsets.reduce((n: number, s: any) => n + s.orders, 0));
      expect(c.delivered).toBe(c.adsets.reduce((n: number, s: any) => n + s.delivered, 0));
      campaignSpendTotal += num(c.spend); orderTotal += c.orders; deliveredTotal += c.delivered;
    }
    expect(campaignSpendTotal).toBeCloseTo(num(totals.spend), 2); // Total spend = the sum of the campaign rows
    expect(num(unattributed.spend)).toBe(0); // the Unattributed row holds no spend
    expect(num(totals.spend)).toBe(4400 + 1000 + 600 + 800);
    expect(orderTotal + unattributed.orders).toBe(totals.orders);
    expect(deliveredTotal + unattributed.delivered).toBe(totals.delivered);
    // Every in-scope order of tenant A is in a campaign row or in Unattributed: 33 + 9 + 1 + 5 + 2 + 3 + 2 (MG_F) + 4 unattributed
    const inScope = await prismaBase.order.count({ where: { tenantId: a, deletedAt: null, status: { notIn: ['payment_pending', 'payment_failed', 'digital_delivered'] }, createdAt: { gte: at('2026-11-01'), lt: at('2026-11-11') }, OR: [{ metaAdId: { not: null } }, { fbc: { not: null } }, { fbp: { not: null } }, { utmSource: { equals: 'facebook', mode: 'insensitive' } }] } });
    expect(totals.orders).toBe(inScope);
  });

  it('the Unattributed row: Meta orders with no ad ID or an unknown one, no spend; the spend no ad holds is on its campaign', async () => {
    const { unattributed, campaigns: rows } = await get();
    expect(unattributed).toMatchObject({ orders: 4, delivered: 2, lowData: true, costPerDelivered: null });
    expect(unattributed.spend.store).toBe('0.00');
    expect(find(rows, 'campaignName', 'MG_A').unattributedSpend.store).toBe('100.00');
  });

  it('never counts deleted, digital, out-of-range or other-tenant orders, and never shows tenant B rows', async () => {
    const { campaigns: rows } = await get();
    const mgA = find(rows, 'campaignName', 'MG_A');
    expect(find(mgA.adsets, 'adsetId', 'S1').ads.find((x: any) => x.adId === '1001')).toMatchObject({ orders: 33, delivered: 20 });
    expect(JSON.stringify(rows)).not.toMatch(/secretB|7777|8001/);
  });

  it('an ad with orders in the range and spend only before it keeps its orders in a zero-spend row', async () => {
    const { campaigns: rows } = await get();
    const mgF = find(rows, 'campaignName', 'MG_F');
    expect(mgF).toMatchObject({ orders: 2, delivered: 2 });
    expect(num(mgF.spend)).toBe(0);
    expect(mgF.adsets[0].ads[0]).toMatchObject({ adId: '5001', orders: 2 });
    expect(num(mgF.adsets[0].ads[0].spend)).toBe(0);
  });

  // ---- Status branches (the pure rule has its own unit test, orderStatus.test.ts)
  it('Winning on every level, from the row\'s own yield (30+ finished orders) and open orders', async () => {
    const { campaigns: rows } = await get();
    const mgA = find(rows, 'campaignName', 'MG_A');
    const ad1 = find(find(mgA.adsets, 'adsetId', 'S1').ads, 'adId', '1001');
    // AD1: 20 delivered / 30 finished = 66.7%; 3 open -> expected 22; 3000 / 22 = 136.36 <= 157.25
    expect(ad1).toMatchObject({ status: 'Winning', lowData: false, orders: 33, delivered: 20 });
    expect(ad1.costPerDelivered.store).toBe('136.36');
    // S1: 22 delivered / 33 finished, 9 open -> expected 28; 3700 / 28 = 132.14
    expect(find(mgA.adsets, 'adsetId', 'S1')).toMatchObject({ status: 'Winning', lowData: false });
    expect(find(mgA.adsets, 'adsetId', 'S1').costPerDelivered.store).toBe('132.14');
    // Campaign (tracked): 23 delivered / 34 finished, 9 open -> 23 + 9 x 23/34 = 29.09; the ad sets hold 4300 (not the campaign-level 4400): 4300 / 29.0882 = 147.83
    expect(mgA).toMatchObject({ status: 'Winning', lowData: false, statusSource: 'orders' });
    expect(mgA.costPerDelivered.store).toBe('147.83');
    expect(num(mgA.spend)).toBe(4400); // the spend column stays campaign-level
  });

  it('On track with low data: 3 finished orders use the product yield 33.3% for the 6 open orders', async () => {
    const { campaigns: rows } = await get();
    const ad2 = find(find(find(rows, 'campaignName', 'MG_A').adsets, 'adsetId', 'S1').ads, 'adId', '1002');
    // expected 2 + 6 x 0.333 = 3.998; 700 / 3.998 = 175.09 (157.25 < x <= 185)
    expect(ad2).toMatchObject({ status: 'On track', lowData: true, orders: 9, delivered: 2 });
    expect(ad2.costPerDelivered.store).toBe('175.09');
  });

  it('Over max CPA: spend with 0 orders', async () => {
    const { campaigns: rows } = await get();
    const ad3 = find(find(find(rows, 'campaignName', 'MG_A').adsets, 'adsetId', 'S2').ads, 'adId', '1003');
    expect(ad3).toMatchObject({ status: 'Over max CPA', orders: 0, costPerDelivered: null, lowData: true });
  });

  it('a fixture ad with a low Meta CPA and 1 delivery shows Over max CPA, and the ad set holding it too', async () => {
    const { campaigns: rows } = await get();
    const s2 = find(find(rows, 'campaignName', 'MG_A').adsets, 'adsetId', 'S2');
    const ad4 = find(s2.ads, 'adId', '1004');
    expect(ad4.cpa.store).toBe('4.00'); // Meta says 200 / 50 purchases
    expect(ad4).toMatchObject({ status: 'Over max CPA', delivered: 1, lowData: true });
    expect(ad4.costPerDelivered.store).toBe('200.00');
    expect(s2.status).toBe('Over max CPA'); // 600 / 1 delivered
  });

  it('Paused: a campaign paused in Meta pauses its ad sets and ads; a paused ad in an active campaign pauses its ad set, not the campaign', async () => {
    const { campaigns: rows } = await get();
    const mgB = find(rows, 'campaignName', 'MG_B');
    expect([mgB.status, mgB.adsets[0].status, mgB.adsets[0].ads[0].status]).toEqual(['Paused', 'Paused', 'Paused']);
    const mgD = find(rows, 'campaignName', 'MG_D');
    expect(mgD.status).not.toBe('Paused');
    expect(mgD.adsets[0].status).toBe('Paused'); // every ad with a status is paused
    expect(mgD.adsets[0].ads[0]).toMatchObject({ status: 'Paused', adStatus: 'ADSET_PAUSED' });
  });

  it('Not mapped: a campaign with no product, and its ad sets and ads', async () => {
    const { campaigns: rows } = await get();
    const xx = find(rows, 'campaignName', 'XX_C');
    expect([xx.status, xx.adsets[0].status, xx.adsets[0].ads[0].status]).toEqual(['Not mapped', 'Not mapped', 'Not mapped']);
    expect(xx.maxCpa).toBeNull();
  });

  it('keeps the old fields: Meta CPA, Max CPA and projected delivered stay on every level', async () => {
    const { campaigns: rows } = await get();
    const mgA = find(rows, 'campaignName', 'MG_A');
    expect(mgA.maxCpa).toMatchObject({ available: true, yieldPct: 33.3 });
    expect(mgA.maxCpa.maxCpa.store).toBe('61.61');
    expect(mgA.cpa.store).toBe('880.00'); // 4400 / 5 purchases (campaign-level row)
    expect(mgA.adsets[0].ads[0].maxCpa.maxCpa.store).toBe('61.61');
    expect(mgA.projectedDelivered).toBe(1.7);
  });

  it('GET /campaigns/performance answers with adsets, ads and unattributed', async () => {
    const res = await request(app).get('/api/marketing/campaigns/performance?from=2026-11-01&to=2026-11-10').set(bearer(ownerA.token));
    expect(res.status).toBe(200);
    expect(res.body.unattributed).toMatchObject({ orders: 4, delivered: 2 });
    expect(res.body.campaigns.find((c: any) => c.campaignName === 'MG_A').adsets).toHaveLength(2);
  });

  it('tenant B sees only its own ad, and A\'s ad ID with no ad row of its own is Unattributed', async () => {
    const res = await runInTenant(b, () => campaigns(R));
    expect(res.campaigns.map((c) => c.campaignName)).toEqual(['MG_secretB']);
    expect(res.campaigns[0].adsets[0].ads[0]).toMatchObject({ adId: '8001', orders: 3 });
    expect(res.unattributed.orders).toBe(2);
  });
});

describe('status source: Meta CPA while no order carries an ad ID', () => {
  // A range with spend but no order with a metaAdId. Spend 300 over 10 Meta purchases: Meta CPA 30 (Winning, <= 85% of max CPA 61.61); by orders it is Over max CPA.
  const R2 = { from: '2026-11-20', to: '2026-11-25' };
  const mine = (rows: any[]) => rows.find((r) => r.campaignName === 'MG_U');

  beforeAll(async () => {
    await prismaBase.metaSpendDay.create({
      data: { tenantId: a, adAccountId: acctA, campaignId: 'MG_U', campaignName: 'MG_U', date: utcDateOfYmd('2026-11-22'), currency: 'GHS', spend: 300, impressions: 1000, linkClicks: 100, purchases: 10, campaignStatus: 'ACTIVE', pulledAt: new Date() },
    });
    await adRow(a, acctA, 'MG_U', { id: '6001', adset: 'SU', spend: 300, purchases: 10, date: '2026-11-22' });
  });
  afterAll(async () => {
    await prismaBase.order.deleteMany({ where: { tenantId: a, metaAdId: '6001' } });
  });

  it('untracked range: campaign Status and lowData from the Meta CPA, ad set and ad Status null, statusSource meta', async () => {
    const res = await inA(() => campaigns(R2));
    expect(res.statusSource).toBe('meta');
    const c = mine(res.campaigns);
    expect(c.statusSource).toBe('meta');
    expect(c.status).toBe('Winning'); // Meta CPA 30 <= 85% of the max CPA 61.61
    expect(c.lowData).toBe(false); // product cohort has 73 closed orders
    expect(c.adsets[0].status).toBeNull();
    expect(c.adsets[0].ads[0].status).toBeNull();
    expect(num(c.adsets[0].spend)).toBe(300); // the numbers stay
    expect(c.adsets[0].ads[0].purchases).toBe(10);
    expect(res.unattributed.orders).toBe(0);
  });

  it('one order with an ad ID in the range switches to statusSource orders and the order-based rule', async () => {
    await orders(a, custA, '6001', 'delivered', 1, { createdAt: at('2026-11-22') });
    const res = await inA(() => campaigns(R2));
    expect(res.statusSource).toBe('orders');
    const c = mine(res.campaigns);
    expect(c.statusSource).toBe('orders');
    expect(c.status).toBe('Over max CPA'); // 300 / 1 expected delivered > 185
    expect(c.lowData).toBe(true);
    expect(c.adsets[0].status).toBe('Over max CPA');
    expect(c.adsets[0].ads[0].status).toBe('Over max CPA');
  });

  it('the API carries statusSource', async () => {
    const res = await request(app).get('/api/marketing/campaigns/performance?from=2026-11-01&to=2026-11-10').set(bearer(ownerA.token));
    expect(res.body.statusSource).toBe('orders');
  });
});

describe('per-campaign status source: a tracked and an untracked campaign in one range', () => {
  // Range with two campaigns. MG_T: an order carries the ID of its ad. MG_N: no order does, so it keeps the Meta CPA (400 / 10 = 40, Winning).
  const R3 = { from: '2026-11-26', to: '2026-11-30' };
  const day = utcDateOfYmd('2026-11-27');
  const metaDay = (campaign: string, spend: number, purchases: number) => prismaBase.metaSpendDay.create({
    data: { tenantId: a, adAccountId: acctA, campaignId: campaign, campaignName: campaign, date: day, currency: 'GHS', spend, impressions: 1000, linkClicks: 100, purchases, campaignStatus: 'ACTIVE', pulledAt: new Date() },
  });

  beforeAll(async () => {
    await metaDay('MG_T', 500, 5);
    await adRow(a, acctA, 'MG_T', { id: '7001', adset: 'ST', spend: 200, date: '2026-11-27' }); // ads hold 200 of the 500
    await orders(a, custA, '7001', 'delivered', 1, { createdAt: at('2026-11-27') });
    await metaDay('MG_N', 400, 10);
    await adRow(a, acctA, 'MG_N', { id: '7101', adset: 'SN', spend: 400, purchases: 10, date: '2026-11-27' });
    await orders(a, custA, null, 'delivered', 1, { fbc: 'fb.1.1.zzz', createdAt: at('2026-11-28') }); // Unattributed
  });

  it('each campaign gets its own rule and statusSource; the top-level one is orders when any campaign is tracked', async () => {
    const res = await inA(() => campaigns(R3));
    const t = res.campaigns.find((c) => c.campaignName === 'MG_T')!;
    const n = res.campaigns.find((c) => c.campaignName === 'MG_N')!;
    expect(res.statusSource).toBe('orders');
    expect(t.statusSource).toBe('orders');
    expect(n.statusSource).toBe('meta');
    // MG_N: Meta CPA 40 <= 52.36 Winning, even though no order is tied to its ads; ad set and ad Status null
    expect(n.status).toBe('Winning');
    expect(n.lowData).toBe(false);
    expect(n.adsets[0].status).toBeNull();
    expect(n.adsets[0].ads[0].status).toBeNull();
    expect(n).toMatchObject({ orders: 0 });
    // MG_T: order rule, 1 delivered; ad-level spend 200 (not the campaign-level 500) / 1 expected delivered = 200 > 185
    expect(t.status).toBe('Over max CPA');
    expect(t.costPerDelivered?.store).toBe('200.00');
    expect(t.adsets[0].status).toBe('Over max CPA');
    expect(num(t.spend)).toBe(500);
    expect(num(t.unattributedSpend)).toBe(300);
  });

  it('Total spend is the sum of the campaigns, Total orders is campaigns plus Unattributed, cost per delivered is total spend / total delivered', async () => {
    const res = await inA(() => campaigns(R3));
    expect(num(res.totals.spend)).toBe(900);
    expect(res.campaigns.reduce((n, c) => n + num(c.spend), 0)).toBe(900);
    expect(res.unattributed).toMatchObject({ orders: 1, delivered: 1, costPerDelivered: null });
    expect(num(res.unattributed.spend)).toBe(0);
    expect(res.totals.orders).toBe(res.campaigns.reduce((n, c) => n + c.orders, 0) + res.unattributed.orders);
    expect(res.totals.orders).toBe(2);
    expect(res.totals.delivered).toBe(2);
    expect(res.totals.costPerDelivered?.store).toBe('450.00'); // 900 / 2
  });
});
