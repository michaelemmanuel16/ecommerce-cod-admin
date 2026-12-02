/**
 * Round G: CodAdmin is for any country. A Kenya store (KES, Africa/Nairobi, +254) and a Brazil store (BRL,
 * America/Sao_Paulo, +55) get the right phones, currency sign, dates and FX with no code written for them: the zone and
 * country come from the tenant's own settings, the rest from libphonenumber-js, Intl and country-state-city.
 */
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';
import { makeCustomer, makeOrder } from './helpers/kpiOrders';
import { deliveredRevenueByDay } from '../../services/kpi/revenue';
import { getStoreTimeZone, localDate, startOfDay } from '../../services/kpi/dates';
import { ensureStoreSettings } from '../../services/storeSettingsService';
import { storeCountryOf } from '../../utils/storeSettings';
import { countryCodeOfTenant, countryNameOfTenant } from '../../services/locationService';
import { formatPhoneLocal, normalizePhone, phoneLookupVariants } from '../../utils/phone';
import { formatPhoneNumber } from '../../services/whatsappService';
import { normalizePhone as capiPhone } from '../../services/metaCapiService';
import { setFxProvider } from '../../services/fx/fxProvider';
import { extraCurrencies, makeConverter, rateOn, refreshAutoRates, setManualRate } from '../../services/fxService';
import * as Money from '../../utils/money';

jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const d = (iso: string) => new Date(iso);

let nairobi: string;
let accra: string;
let brazil: string;
let brazilAds: string;

async function store(label: string, tenant: { currency: string; region?: string }, timeZone: string): Promise<string> {
  const t = await createTenant(label, tenant);
  await prismaBase.systemConfig.create({ data: { tenantId: t.id, businessName: label, timeZone } });
  await ensureStoreSettings(t.id);
  return t.id;
}

beforeAll(async () => {
  nairobi = await store('Any Nairobi', { currency: 'KES', region: 'Kenya' }, 'Africa/Nairobi');
  accra = await store('Any Accra', { currency: 'GHS', region: 'Ghana' }, 'Africa/Accra');
  brazil = await store('Any Brazil', { currency: 'BRL', region: 'Brazil' }, 'America/Sao_Paulo');
  brazilAds = await store('Any Brazil Ads', { currency: 'BRL', region: 'Brazil' }, 'America/Sao_Paulo');
}, 30000);

afterAll(async () => {
  await deleteTenantRows([nairobi, accra, brazil, brazilAds]);
  await prismaBase.$disconnect();
});

describe('time zone: the store day (Kenya)', () => {
  it('an order at 22:30 UTC on 30 Nov counts in 1 Dec for a Nairobi store and in 30 Nov for an Accra store', async () => {
    const at = d('2026-11-30T22:30:00Z');
    for (const tenantId of [nairobi, accra]) {
      const customerId = (await makeCustomer(tenantId)).id;
      await makeOrder({ tenantId, customerId, status: 'delivered', totalAmount: 100, deliveryDate: at });
    }
    const wide = { from: d('2026-11-28T00:00:00Z'), to: d('2026-12-03T00:00:00Z') };
    const nairobiDays = await deliveredRevenueByDay(nairobi, wide.from, wide.to);
    const accraDays = await deliveredRevenueByDay(accra, wide.from, wide.to);
    expect(nairobiDays.map((x) => x.date)).toEqual(['2026-12-01']);
    expect(accraDays.map((x) => x.date)).toEqual(['2026-11-30']);
  });

  it('each tenant reads its own zone; day strings turn into instants in that zone', () => {
    expect(getStoreTimeZone(nairobi)).toBe('Africa/Nairobi');
    expect(getStoreTimeZone(accra)).toBe('Africa/Accra');
    expect(startOfDay('2026-12-01', getStoreTimeZone(nairobi)).toISOString()).toBe('2026-11-30T21:00:00.000Z');
    expect(startOfDay('2026-12-01', getStoreTimeZone(accra)).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('a tenant with no stored zone reads UTC, never a country zone', () => {
    expect(getStoreTimeZone('no-such-tenant')).toBe('UTC');
  });
});

describe('Kenya store: phone, sign, country', () => {
  it('0712 345 678 is +254712345678 for a Nairobi store, and shows back the local way', async () => {
    await runInTenant(nairobi, async () => {
      expect(normalizePhone('0712 345 678')).toBe('+254712345678');
      expect(normalizePhone('712345678')).toBe('+254712345678');
      expect(normalizePhone('254712345678')).toBe('+254712345678');
      expect(formatPhoneLocal('+254712345678')).toBe('0712 345678');
      expect(phoneLookupVariants('0712345678')).toEqual(expect.arrayContaining(['+254712345678', '0712345678', '254712345678', '712345678']));
      expect(formatPhoneNumber('0712345678')).toBe('254712345678');
    });
  });

  it('the Ghana number of a Nairobi customer keeps its own country and is shown in full', async () => {
    await runInTenant(nairobi, async () => {
      expect(normalizePhone('+233245550103')).toBe('+233245550103');
      expect(formatPhoneLocal('+233245550103')).toBe('+233245550103');
    });
  });

  it('country, sign and CAPI phone follow the tenant', async () => {
    expect(await countryCodeOfTenant(nairobi)).toBe('KE');
    expect(await countryNameOfTenant(nairobi)).toBe('Kenya');
    expect(Money.formatWithSign('1234.5', 'KES')).toBe('KES 1,234.50'); // Intl has no narrow sign for KES: the code shows
    expect(capiPhone('0712345678', 'Kenya')).toBe('254712345678');
  });
});

describe('Brazil store: no code written for it', () => {
  it('phones: +55 numbers in local and international form', async () => {
    expect(storeCountryOf(brazil)).toBe('BR');
    await runInTenant(brazil, async () => {
      expect(normalizePhone('(11) 91234-5678')).toBe('+5511912345678');
      expect(normalizePhone('11912345678')).toBe('+5511912345678');
      expect(normalizePhone('+55 11 91234 5678')).toBe('+5511912345678');
      expect(formatPhoneLocal('+5511912345678')).toBe('(11) 91234-5678');
      expect(formatPhoneNumber('(11) 91234-5678')).toBe('5511912345678');
      expect(phoneLookupVariants('11912345678')).toEqual(expect.arrayContaining(['+5511912345678', '5511912345678', '11912345678']));
    });
    expect(capiPhone('11912345678', 'Brazil')).toBe('5511912345678');
  });

  it('currency sign: R$ from Intl', () => {
    expect(Money.formatWithSign('1234.5', 'BRL')).toBe('R$1,234.50');
    expect(Money.formatWithSign('8', 'BRL')).toBe('R$8');
  });

  it('dates: the Sao Paulo day, UTC-3', () => {
    const zone = getStoreTimeZone(brazil);
    expect(zone).toBe('America/Sao_Paulo');
    expect(localDate(d('2026-12-01T02:30:00Z'), zone)).toBe('2026-11-30');
    expect(startOfDay('2026-12-01', zone).toISOString()).toBe('2026-12-01T03:00:00.000Z');
  });

  it('FX: any pair works, in both directions, with rates fetched for the store currency', async () => {
    setFxProvider({ name: 'fake', fetchRates: async (base) => (base === 'BRL' ? { USD: 0.2, EUR: 0.18 } : {}) });
    await setManualRate(brazil, null, { to: 'USD', rate: 0.2, date: '2026-12-01' });
    const result = await refreshAutoRates(brazil, { now: d('2026-12-01T12:00:00Z') });
    expect(result.pairs).toBeGreaterThan(0);
    const usdToBrl = await rateOn(brazil, 'USD', 'BRL', '2026-12-01');
    expect(Money.toApi(usdToBrl!.rate)).toBe('5.00');
    const convert = makeConverter(brazil, 'BRL');
    await convert.warm([{ currency: 'USD', ymd: '2026-12-01' }]);
    expect(Money.toApi(convert.convert('10', 'USD', '2026-12-01'))).toBe('50.00');
  });

  it('FX: the rate for a USD ad account is fetched with no rate typed first', async () => {
    setFxProvider({ name: 'fake', fetchRates: async (base) => (base === 'BRL' ? { USD: 0.2 } : {}) });
    await prismaBase.metaAdAccount.create({ data: { tenantId: brazilAds, accountId: 'act_1', name: 'Ads', currency: 'USD', timezone: 'America/Sao_Paulo', accessToken: 'x' } });
    expect(await extraCurrencies(brazilAds)).toEqual(['USD']);
    const result = await refreshAutoRates(brazilAds, { now: d('2026-12-01T12:00:00Z') });
    expect(result).toMatchObject({ pairs: 1, written: 1 });
    expect(Money.toApi((await rateOn(brazilAds, 'USD', 'BRL', '2026-12-01'))!.rate)).toBe('5.00');
  });
});
