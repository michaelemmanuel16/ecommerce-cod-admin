import { Country } from 'country-state-city';

// Lowercased country name and ISO code -> ISO code, built once from the library (any country, no table of ours).
const COUNTRY_BY_KEY = new Map(Country.getAllCountries().flatMap((c) => [[c.isoCode.toLowerCase(), c.isoCode], [c.name.toLowerCase(), c.isoCode]] as const));

/** ISO2 code of a country given as a name ('Kenya') or a code ('ke'), or null. */
export const countryCodeOf = (input: string | null | undefined): string | null => COUNTRY_BY_KEY.get((input ?? '').trim().toLowerCase()) ?? null;

/**
 * The store country of a tenant, as an ISO2 code. `Tenant.region` holds the country the owner picked at set-up; an older tenant
 * without one gets the country that is the only user of its currency (NGN, KES, BRL). A shared currency (USD, EUR) says nothing: null.
 */
export function storeCountryCode(region: string | null | undefined, currency: string | null | undefined): string | null {
  const picked = countryCodeOf(region);
  if (picked) return picked;
  if (!currency) return null;
  const users = Country.getAllCountries().filter((c) => c.currency === currency);
  return users.length === 1 ? users[0].isoCode : null;
}

/**
 * A starting time zone for a country, from the library's own zone list: its only zone, or for a country with several the first
 * zone of the most common offset. Only a starting point: the owner can change it in Settings > Business.
 */
export function defaultZoneOfCountry(code: string): string | null {
  const zones = Country.getCountryByCode(code)?.timezones ?? [];
  if (zones.length === 0) return null;
  const counts = new Map<number, number>();
  for (const z of zones) counts.set(z.gmtOffset, (counts.get(z.gmtOffset) ?? 0) + 1);
  const modal = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return zones.find((z) => z.gmtOffset === modal)!.zoneName;
}
