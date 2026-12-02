// Unified country utility using the country-state-city package: every country the library lists, no table of ours.
import { Country, State, ICountry, IState } from 'country-state-city';
import { useConfigStore } from '../stores/configStore';

const COUNTRIES: ICountry[] = Country.getAllCountries();
const BY_NAME = new Map(COUNTRIES.map((c) => [c.name.toLowerCase(), c]));
const BY_CODE = new Map(COUNTRIES.map((c) => [c.isoCode.toLowerCase(), c]));

const countryOf = (nameOrCode: string): ICountry | undefined => {
  const key = (nameOrCode ?? '').trim().toLowerCase();
  return BY_NAME.get(key) ?? BY_CODE.get(key);
};

/**
 * Get the ISO2 country code from a country name (or a code).
 * @returns ISO2 country code, or '' when the country is not known
 */
export function getCountryCode(countryName: string): string {
  return countryOf(countryName)?.isoCode ?? '';
}

/**
 * Get all regions/states for a given country
 * @param countryName - The country name
 * @returns Array of region/state names (empty when the country has none or is not known)
 */
export function getRegionsForCountry(countryName: string): string[] {
  const countryCode = getCountryCode(countryName);
  if (!countryCode) return [];
  const states: IState[] = State.getStatesOfCountry(countryCode);
  return states.map(state => state.name);
}

/**
 * Get the currency code for a given country
 * @param countryName - The country name
 * @returns Currency code, or '' when the country is not known
 */
export function getCurrencyForCountry(countryName: string): string {
  return countryOf(countryName)?.currency ?? '';
}

/**
 * The one currency list (F-1232). Onboarding and Settings both render from it: every ISO currency the runtime knows.
 */
const currencyCodes = (): string[] => {
  try {
    return (Intl as unknown as { supportedValuesOf(key: string): string[] }).supportedValuesOf('currency');
  } catch {
    return ['USD', 'EUR', 'GBP'];
  }
};
export const SUPPORTED_CURRENCIES: readonly string[] = [...new Set(currencyCodes())].sort();

let displayNames: Intl.DisplayNames | null | undefined;
const currencyName = (code: string): string => {
  if (displayNames === undefined) {
    try {
      displayNames = new Intl.DisplayNames(['en'], { type: 'currency' });
    } catch {
      displayNames = null;
    }
  }
  return displayNames?.of(code) || code;
};

/** Label for a currency picker option, e.g. "NGN - Nigerian Naira (₦)". */
export function getCurrencyOptionLabel(code: string): string {
  return `${code} - ${currencyName(code)} (${getCurrencySymbol(code)})`;
}

/**
 * Get the currency symbol for a given currency code, from Intl's narrow symbol (no table of ours).
 * @returns Currency symbol (e.g., 'GH₵', '₦', 'KSh', 'R$'); the code itself when Intl has none
 */
export function getCurrencySymbol(currency: string): string {
  try {
    const parts = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
    return parts.find((p) => p.type === 'currency')?.value ?? currency;
  } catch {
    return currency;
  }
}

/**
 * Format a price with currency
 * @param amount - The amount to format
 * @param currency - The currency code
 * @returns Formatted price string (e.g., "GHS 100.00")
 */
export function formatCurrency(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency,
  }).format(amount);
}

/**
 * Format a price with currency symbol
 * @param amount - The amount to format
 * @param currency - The currency code
 * @returns Formatted price string with symbol (e.g., "GH₵ 100.00")
 */
export function formatCurrencyWithSymbol(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency,
  }).format(amount);
}

/**
 * Get list of all countries
 * @returns Array of country names
 */
export function getSupportedCountries(): string[] {
  return COUNTRIES.map((c) => c.name);
}

/**
 * The store country name for a currency: the country the owner picked when it uses that currency, else the only country
 * that uses it; '' when neither says (a shared currency such as USD or EUR with no country picked).
 */
export function getCountryByCurrency(currency: string): string {
  const picked = useConfigStore.getState().country;
  if (picked && getCurrencyForCountry(picked) === currency) return picked;
  const users = COUNTRIES.filter((c) => c.currency === currency);
  return users.length === 1 ? users[0].name : '';
}

/**
 * Get all country data for a given country name
 * @param countryName - The country name
 * @returns Country object with all data
 */
export function getCountryData(countryName: string): ICountry | undefined {
  return countryOf(countryName);
}
