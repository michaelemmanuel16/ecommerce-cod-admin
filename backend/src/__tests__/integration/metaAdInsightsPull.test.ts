/**
 * M8b-T09 (COD-204): ad-level pull into the real test DB. Meta HTTP is mocked.
 * Ad rows of a day sum to the campaign row, a DELETED ad keeps its spend, paging is followed,
 * conversion counts need IDs, and a re-pull updates instead of duplicating.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, jest } from '@jest/globals';
import '../mocks/socketInstance.mock';
import '../mocks/logger.mock';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { encryptString } from '../../utils/providerCrypto';
import { pullAccount, pullAccountAds } from '../../services/marketing/metaInsightsService';
import { createTenant } from './helpers/twoTenants';

let tenantId: string;
let adAccountId: number;
let adSpend = { a: '60.00', b: '40.00' };

const actions = (purchases: number) => [
  { action_type: 'offsite_conversion.fb_pixel_purchase', value: String(purchases) },
  { action_type: 'offsite_conversion.custom.111', value: '4' },
  { action_type: 'offsite_conversion.custom.222', value: '2' },
];
const ad = (id: string, status: string, spend: string, purchases: number) => ({
  account_currency: 'NGN', campaign_id: '6001', campaign_name: 'C1', adset_id: '7001', adset_name: 'S1',
  ad_id: id, ad_name: `Ad ${id}`, date_start: '2026-11-09', spend, impressions: '1000', inline_link_clicks: '20',
  actions: actions(purchases), _status: status,
});

beforeAll(async () => {
  process.env.PROVIDER_ENCRYPTION_KEY = 'a'.repeat(64);
  tenantId = (await createTenant('metaadpull')).id;
  adAccountId = (await prismaBase.metaAdAccount.create({
    data: {
      tenantId, accountId: '1002', name: 'MG Ads', currency: 'NGN', timezone: 'Africa/Accra',
      accessToken: encryptString('TOKEN_VALUE'), tokenType: 'system_user', scopes: ['ads_read'],
    },
  })).id;
}, 60000);

beforeEach(() => {
  (global as any).fetch = jest.fn(async (url: string) => {
    let body: any;
    if (url.includes('level=campaign')) {
      body = { data: [{ account_currency: 'NGN', campaign_id: '6001', campaign_name: 'C1', date_start: '2026-11-09', spend: '100.00', impressions: '2000', inline_link_clicks: '40', actions: actions(3) }] };
    } else if (url.includes('level=ad') && !url.includes('after=b')) {
      body = { data: [ad('8001', 'ACTIVE', adSpend.a, 2)], paging: { next: 'https://graph.facebook.com/v25.0/act_1002/insights?level=ad&after=b' } };
    } else if (url.includes('after=b')) {
      body = { data: [ad('8002', 'DELETED', adSpend.b, 1)] };
    } else {
      // ids lookup, campaign or ad
      body = { '6001': { effective_status: 'ACTIVE' }, '8001': { effective_status: 'ACTIVE' }, '8002': { effective_status: 'DELETED' } };
    }
    return { ok: true, status: 200, json: async () => body, headers: { get: () => null } };
  });
});

afterAll(async () => {
  await prismaBase.metaAdSpendDay.deleteMany({ where: { tenantId } });
  await prismaBase.metaSpendDay.deleteMany({ where: { tenantId } });
  await prismaBase.metaAdAccount.deleteMany({ where: { tenantId } });
  await prismaBase.tenant.delete({ where: { id: tenantId } });
  await prismaBase.$disconnect();
});

const now = new Date('2026-11-11T10:00:00Z');
const pull = async () => {
  const dates = await runInTenant(tenantId, () => pullAccount(adAccountId, 3, { now }));
  await runInTenant(tenantId, () => pullAccountAds(adAccountId, dates, { now }));
};
const adRows = () => prismaBase.metaAdSpendDay.findMany({ where: { adAccountId }, orderBy: { adId: 'asc' } });

describe('ad-level pull against the database', () => {
  it('ad rows sum to the campaign row; the DELETED ad keeps its spend; paging followed; conversions 0 without IDs', async () => {
    await pull();
    const rows = await adRows();
    expect(rows.map((r) => [r.adId, r.adStatus, r.spend.toString(), r.currency, r.metaConfirmed, r.metaDelivered])).toEqual([
      ['8001', 'ACTIVE', '60', 'NGN', 0, 0],
      ['8002', 'DELETED', '40', 'NGN', 0, 0],
    ]);
    const camp = await prismaBase.metaSpendDay.findFirstOrThrow({ where: { adAccountId, campaignId: '6001' } });
    const sum = rows.reduce((t, r) => t + Number(r.spend), 0);
    expect(sum).toBe(Number(camp.spend));
    expect(rows.reduce((t, r) => t + r.purchases, 0)).toBe(camp.purchases);
    expect(rows[0]).toMatchObject({ tenantId, campaignId: '6001', adsetId: '7001', adsetName: 'S1', adName: 'Ad 8001' });
  });

  it('reads custom conversions once the account IDs are set, and a re-pull updates rows instead of duplicating', async () => {
    await prismaBase.metaAdAccount.update({ where: { id: adAccountId }, data: { confirmedConversionId: '111', deliveredConversionId: '222' } });
    adSpend = { a: '70.00', b: '40.00' };
    await pull();
    const rows = await adRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ adId: '8001', metaConfirmed: 4, metaDelivered: 2 });
    expect(rows[0].spend.toString()).toBe('70');
    expect(rows[1].adStatus).toBe('DELETED');
  });
});
