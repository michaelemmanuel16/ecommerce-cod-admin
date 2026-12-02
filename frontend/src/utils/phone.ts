import { getExampleNumber, parsePhoneNumberFromString, type CountryCode, type PhoneNumber } from 'libphonenumber-js/min';
import examples from 'libphonenumber-js/examples.mobile.json';
import { useConfigStore } from '../stores/configStore';

/**
 * Phone number normalization (M1-T04, F-751) for any country, with libphonenumber-js (no table of ours).
 * Stored form is E.164 (`+254712345678`). Same rules as backend utils/phone.ts: a local number is read in the store
 * country (`defaultCountry`, else the one the config store holds), a number with a plus or 00 keeps its own country.
 */

const PHONE_CHARS = /^\+?[\d\s\-().]+$/;

const regionOf = (defaultCountry?: string | null): CountryCode | undefined =>
  ((defaultCountry || useConfigStore.getState().countryCode) || undefined) as CountryCode | undefined;

function parsePhone(input: string | null | undefined, defaultCountry?: string | null): PhoneNumber | null {
  if (input == null) return null;
  const trimmed = String(input).trim();
  if (!trimmed || !PHONE_CHARS.test(trimmed)) return null;

  let digits = trimmed.replace(/\D/g, '');
  const international = trimmed.startsWith('+') || digits.startsWith('00');
  if (digits.startsWith('00') && !trimmed.startsWith('+')) digits = digits.slice(2);
  if (international) {
    const number = parsePhoneNumberFromString(`+${digits}`);
    return number?.isPossible() ? number : null;
  }
  const region = regionOf(defaultCountry);
  const local = region ? parsePhoneNumberFromString(digits, region) : undefined;
  if (local?.isValid()) return local;
  const typedWithoutPlus = parsePhoneNumberFromString(`+${digits}`);
  if (typedWithoutPlus?.isValid()) return typedWithoutPlus;
  return local?.isPossible() ? local : null;
}

/** The E.164 number, or null when the input is not a phone number of the store country or an international one. */
export function normalizePhone(input: string | null | undefined, defaultCountry?: string | null): string | null {
  return parsePhone(input, defaultCountry)?.number ?? null;
}

/**
 * A stored E.164 phone the way people write it in the store country (`+233245550103` is `024 555 0103` in a Ghana store,
 * `+254712345678` is `0712 345678` in a Kenyan one). A number of another country, or anything else, comes back unchanged.
 */
export function formatPhoneLocal(e164: string, country?: string | null): string {
  const region = regionOf(country);
  const number = region && e164.startsWith('+') ? parsePhoneNumberFromString(e164) : undefined;
  return number && number.country === region && number.isPossible() ? number.formatNational() : e164;
}

/** A neutral example number for a phone field: a mobile number of the store country, or "+XXX XX XXX XXXX" when it is not known. */
export function phonePlaceholder(country?: string | null): string {
  const region = regionOf(country);
  const example = region ? getExampleNumber(region, examples) : undefined;
  return example ? example.formatNational() : '+XXX XX XXX XXXX';
}

/** Fewer than 9 digits is an error unless it is a real number of the store country (F-317). */
export const phoneOk = (phone: string): boolean => phone.replace(/\D/g, '').length >= 9 || normalizePhone(phone) !== null;

/** Two phones are the same person's when their last 9 digits match (+233245550182 and 0245550182). */
export const samePhone = (a: string | null | undefined, b: string): boolean => {
  const x = (a ?? '').replace(/\D/g, '');
  const y = b.replace(/\D/g, '');
  return x.length >= 9 && y.length >= 9 && x.slice(-9) === y.slice(-9);
};
