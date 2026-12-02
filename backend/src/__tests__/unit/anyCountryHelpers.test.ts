import { describe, it, expect } from '@jest/globals';
import { DEFAULT_GL_ACCOUNTS, glDisplayName } from '../../config/glAccounts';
import { EXPENSE_PAID_FROM, LEGACY_PAID_FROM } from '../../config/expenseCategories';
import { parsePackageField } from '../../utils/packageParser';
import { cleanTown } from '../../services/customerService';
import { countryCodeOf, defaultZoneOfCountry, storeCountryCode } from '../../utils/storeCountry';
import { cacheStoreSettings, clearStoreSettings, storeCountryOf, storeTimeZoneOf } from '../../utils/storeSettings';
import { currencySign } from '../../utils/money';
import { localDateTime } from '../../services/kpi/dates';
import { getRegionsForCountry } from '../../utils/regions';
import { townsForForm } from '../../services/locationService';

describe('GL 1010 label', () => {
  it('new tenants get "Cash at bank"; an old stored name still shows as the code-based label', () => {
    expect(DEFAULT_GL_ACCOUNTS.find((a) => a.code === '1010')!.name).toBe('Cash at bank');
    expect(glDisplayName('1010', 'Cash at bank and MoMo')).toBe('Cash at bank');
    expect(glDisplayName('1010', 'Cash in Hand')).toBe('Cash at bank');
    expect(glDisplayName('1015', 'Cash with delivery partners')).toBe('Cash with delivery partners');
  });
});

describe('method lists', () => {
  it('a new expense is paid from bank, cash, card or other; momo is legacy only', () => {
    expect([...EXPENSE_PAID_FROM]).toEqual(['bank', 'cash', 'card', 'other']);
    expect([...LEGACY_PAID_FROM]).toEqual(['momo']);
  });
});

describe('store country and zone come from the tenant, from libraries', () => {
  it('country: the one picked, else the only country that uses the currency, else none', () => {
    expect(storeCountryCode('Kenya', 'USD')).toBe('KE');
    expect(storeCountryCode(null, 'BRL')).toBe('BR');
    expect(storeCountryCode(null, 'NGN')).toBe('NG');
    expect(storeCountryCode(null, 'USD')).toBeNull();
    expect(storeCountryCode(null, 'EUR')).toBeNull();
    expect(countryCodeOf('ke')).toBe('KE');
    expect(countryCodeOf('Atlantis')).toBeNull();
  });

  it('starting zone of a country, from the library', () => {
    expect(defaultZoneOfCountry('KE')).toBe('Africa/Nairobi');
    expect(defaultZoneOfCountry('GH')).toBe('Africa/Accra');
    expect(defaultZoneOfCountry('BR')).toMatch(/^America\//);
    expect(defaultZoneOfCountry('XX')).toBeNull();
  });

  it('settings cache: an unknown tenant is UTC and no country', () => {
    clearStoreSettings('t-unknown');
    cacheStoreSettings('t-known', { timeZone: 'Africa/Nairobi', countryCode: 'KE' });
    expect(storeTimeZoneOf('t-known')).toBe('Africa/Nairobi');
    expect(storeCountryOf('t-known')).toBe('KE');
    expect(storeTimeZoneOf('t-unknown')).toBe('UTC');
    clearStoreSettings('t-known');
  });

  it('regions and towns work for any country', () => {
    expect(getRegionsForCountry('KE').length).toBeGreaterThan(40);
    expect(Object.keys(townsForForm('Kenya', { available: ['Nairobi'] }))).toEqual(['Nairobi']);
    expect(townsForForm('Atlantis', {})).toEqual({});
  });
});

describe('text helpers', () => {
  it('package price reads any currency sign or code', () => {
    expect(parsePackageField('BUY TWO SETS - GH₵450').price).toBe(450);
    expect(parsePackageField('BUY TWO SETS - KES 450').price).toBe(450);
    expect(parsePackageField('BUY ONE SET - R$250').price).toBe(250);
    expect(parsePackageField('BUY ONE SET 250').quantity).toBe(1);
  });

  it('the town filter drops any ", <country>" tail', () => {
    expect(cleanTown('Westlands, Kenya')).toBe('Westlands');
    expect(cleanTown('Osu, Ghana')).toBe('Osu');
    expect(cleanTown('Pinheiros, Brazil|12')).toBe('Pinheiros');
  });

  it('currency sign from Intl; a code with no sign keeps its code', () => {
    expect(currencySign('GHS')).toBe('GH₵');
    expect(currencySign('NGN')).toBe('₦');
    expect(currencySign('BRL')).toBe('R$');
    expect(currencySign('KES')).toBe('KES');
  });

  it('exports write the store-zone clock', () => {
    expect(localDateTime(new Date('2026-11-30T22:30:00Z'), 'Africa/Nairobi')).toBe('2026-12-01 01:30');
    expect(localDateTime(new Date('2026-11-30T22:30:00Z'), 'Africa/Accra')).toBe('2026-11-30 22:30');
  });
});
