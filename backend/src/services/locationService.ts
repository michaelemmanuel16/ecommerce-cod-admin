import { City, Country, State } from 'country-state-city';
import { countryCodeOf } from '../utils/storeCountry';
import { storeCountryOf } from '../utils/storeSettings';
import { ensureStoreSettings } from './storeSettingsService';
import { GH_TOWNS } from '../data/towns/GH';
import { baseState } from '../utils/regions';

// Countries where we keep our own town list; every other country uses country-state-city, and a country with no list takes free-text towns.
const OWN_TOWNS: Record<string, Record<string, string[]>> = { GH: GH_TOWNS };

const norm = (s: string): string => s.trim().toLowerCase();

/** Towns of one state, A-Z. Own list when we have one for the country, else the library's cities. */
export function getTowns(countryCode: string, stateName: string): string[] {
  const code = countryCode.toUpperCase();
  const own = OWN_TOWNS[code];
  if (own) {
    // Checkout stores some states with a bracket suffix ("Greater Accra (Tema)"); that is still the base state.
    const key = Object.keys(own).find((k) => norm(k) === norm(baseState(stateName)));
    return key ? own[key] : [];
  }
  const state = State.getStatesOfCountry(code).find((s) => norm(s.name) === norm(stateName));
  if (!state) return [];
  const names = City.getCitiesOfState(code, state.isoCode).map((c) => c.name);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** Towns for every state of a country, keyed by state name. Sent to the public checkout with the regions. */
function getTownsByState(countryCode: string, stateNames: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of stateNames) out[s] = getTowns(countryCode, s);
  return out;
}

/**
 * ISO2 country of a tenant's store (Tenant.region, else the only country that uses its currency), or null when it is not known.
 * Read through the store settings cache, so it is the same answer the phone helpers use.
 */
export async function countryCodeOfTenant(tenantId: string | null | undefined): Promise<string | null> {
  if (tenantId) await ensureStoreSettings(tenantId);
  return storeCountryOf(tenantId);
}

export { countryCodeOf };

/** Country name of the store, the value a new checkout form stores in `country`; null when the store country is not known. */
export async function countryNameOfTenant(tenantId: string | null | undefined): Promise<string | null> {
  const code = await countryCodeOfTenant(tenantId);
  return code ? Country.getCountryByCode(code)?.name ?? null : null;
}

/** Towns for the states a checkout form offers (`regions.available`), for its country name. No country, no towns. */
export function townsForForm(countryName: string | null | undefined, regions: unknown): Record<string, string[]> {
  const code = countryCodeOf(countryName);
  if (!code) return {};
  const available = (regions as { available?: unknown } | null)?.available;
  const states = Array.isArray(available)
    ? available.filter((s): s is string => typeof s === 'string')
    : State.getStatesOfCountry(code).map((s) => s.name);
  return getTownsByState(code, states);
}
