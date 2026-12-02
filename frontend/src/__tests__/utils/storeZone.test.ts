import { describe, it, expect, afterEach } from 'vitest';
import { storeClock, storeDay, todayYmd, formatCurrency, getStoreZone } from '../../utils/format';
import { presetRange as ordersPreset } from '../../pages/orders/urlState';
import { presetRange as reportsPreset } from '../../pages/reports/range';
import { storeTime } from '../../pages/orders/drawer/model';
import { useConfigStore } from '../../stores/configStore';
import { getCountryByCurrency, getCurrencyOptionLabel, getCurrencyForCountry, getRegionsForCountry, SUPPORTED_CURRENCIES } from '../../utils/countries';

// Round G: the store zone is the tenant's own setting. 22:30 UTC on 30 Nov is already 1 Dec in Nairobi (UTC+3), still 30 Nov in Accra (UTC).
const LATE = new Date('2026-11-30T22:30:00Z');

afterEach(() => useConfigStore.getState().reset());

describe('store zone from the tenant setting', () => {
  it('is UTC until the config says otherwise, never a country zone', () => {
    expect(getStoreZone()).toBe('UTC');
    expect(storeDay(LATE)).toBe('2026-11-30');
  });

  it('a Nairobi store reads 22:30 UTC as 01:30 on 1 Dec; an Accra store as 22:30 on 30 Nov', () => {
    useConfigStore.setState({ timeZone: 'Africa/Nairobi' });
    expect(storeDay(LATE)).toBe('2026-12-01');
    expect(todayYmd(LATE)).toBe('2026-12-01');
    expect(storeClock(LATE)).toBe('01:30');
    expect(storeTime(LATE.toISOString())).toBe('1 Dec, 01:30');
    useConfigStore.setState({ timeZone: 'Africa/Accra' });
    expect(storeDay(LATE)).toBe('2026-11-30');
    expect(storeClock(LATE)).toBe('22:30');
  });

  it('the date-range presets start from the store day', () => {
    useConfigStore.setState({ timeZone: 'Africa/Nairobi' });
    expect(ordersPreset('today', LATE)).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    expect(ordersPreset('month', LATE)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(reportsPreset('today', LATE)).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    expect(reportsPreset('lastMonth', LATE)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    useConfigStore.setState({ timeZone: 'Africa/Accra' });
    expect(ordersPreset('today', LATE)).toEqual({ from: '2026-11-30', to: '2026-11-30' });
    expect(reportsPreset('month', LATE)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('a Brazil store uses America/Sao_Paulo (UTC-3): 02:30 UTC on 1 Dec is still 30 Nov', () => {
    useConfigStore.setState({ timeZone: 'America/Sao_Paulo' });
    expect(storeDay(new Date('2026-12-01T02:30:00Z'))).toBe('2026-11-30');
  });
});

describe('any country from the library', () => {
  it('currency signs come from Intl', () => {
    expect(formatCurrency(1234.5, 'BRL')).toBe('R$1,234.50');
    expect(formatCurrency(1200, 'GHS')).toBe('GH₵1,200');
  });

  it('the currency list holds every ISO currency, labelled with name and sign', () => {
    expect(SUPPORTED_CURRENCIES).toEqual(expect.arrayContaining(['USD', 'GHS', 'KES', 'BRL']));
    expect(new Set(SUPPORTED_CURRENCIES).size).toBe(SUPPORTED_CURRENCIES.length);
    expect(getCurrencyOptionLabel('BRL')).toBe('BRL - Brazilian Real (R$)');
  });

  it('regions, currency and country by currency need no table per country', () => {
    expect(getCurrencyForCountry('Brazil')).toBe('BRL');
    expect(getRegionsForCountry('Kenya').length).toBeGreaterThan(40);
    expect(getRegionsForCountry('Atlantis')).toEqual([]);
    expect(getCountryByCurrency('BRL')).toBe('Brazil');
    expect(getCountryByCurrency('USD')).toBe(''); // a shared currency says nothing unless the store country is known
    useConfigStore.setState({ country: 'United States', currency: 'USD' });
    expect(getCountryByCurrency('USD')).toBe('United States');
  });
});
