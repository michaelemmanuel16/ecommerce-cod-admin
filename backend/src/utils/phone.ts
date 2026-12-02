import { parsePhoneNumberFromString, type CountryCode, type PhoneNumber } from 'libphonenumber-js/min';
import { storeCountryOf } from './storeSettings';

/**
 * Phone number normalization (M1-T04) for any country, with libphonenumber-js (no table of ours).
 * Stored form is E.164 (`+254712345678`). Customers saved before this existed are in
 * old forms (`0712345678`, `254712345678`, ...), so lookups use `phoneLookupVariants`.
 * A number typed the local way is read in `defaultCountry`, which is the store country when not given.
 * A number with a plus (or 00) keeps its own country. With no country known, only international numbers parse.
 */

// Digits plus the usual separators. A plus is allowed once, at the start.
const PHONE_CHARS = /^\+?[\d\s\-().]+$/;

type Region = CountryCode | string | null | undefined;
/** `undefined` reads a local number in the store country; `null` or '' means no country, so only international numbers parse. */
const regionOf = (defaultCountry: Region): CountryCode | undefined => ((defaultCountry === undefined ? storeCountryOf() : defaultCountry) || undefined) as CountryCode | undefined;

/** The parsed number of a valid-looking phone, or null. International form wins when the local reading is not a real number. */
function parse(input: string | null | undefined, defaultCountry?: Region): PhoneNumber | null {
  if (input == null) return null;
  const trimmed = String(input).trim();
  if (!trimmed || !PHONE_CHARS.test(trimmed)) return null;

  let digits = trimmed.replace(/\D/g, '');
  const international = trimmed.startsWith('+') || digits.startsWith('00'); // 00254... is the same as +254...
  if (digits.startsWith('00') && !trimmed.startsWith('+')) digits = digits.slice(2);
  if (international) {
    const number = parsePhoneNumberFromString(`+${digits}`);
    return number?.isPossible() ? number : null;
  }
  const region = regionOf(defaultCountry);
  const local = region ? parsePhoneNumberFromString(digits, region) : undefined;
  if (local?.isValid()) return local;
  const typedWithoutPlus = parsePhoneNumberFromString(`+${digits}`); // 254712345678 typed without the plus
  return typedWithoutPlus?.isValid() ? typedWithoutPlus : null;
}

/** Returns the E.164 number, or null when the input is not a phone number of the store country or an international one. */
export function normalizePhone(input: string | null | undefined, defaultCountry?: Region): string | null {
  return parse(input, defaultCountry)?.number ?? null;
}

/**
 * Value to store for a phone field: E.164 when parseable, else the raw trimmed input.
 * Orders must never fail on odd phone input (prod holds values like "Hallo die Conny").
 * null, undefined and '' pass through unchanged, so callers need no guard.
 */
export function normalizePhoneForStorage(input: string, defaultCountry?: Region): string;
export function normalizePhoneForStorage(
  input: string | null | undefined,
  defaultCountry?: Region
): string | null | undefined;
export function normalizePhoneForStorage(
  input: string | null | undefined,
  defaultCountry?: Region
): string | null | undefined {
  if (!input) return input;
  return normalizePhone(input, defaultCountry) ?? String(input).trim();
}

/**
 * An E.164 number of the store country the way people write it there: `+233245550103` -> `024 555 0103`,
 * `+254712345678` -> `0712 345678`. A number of another country, or anything else, comes back unchanged.
 */
export function formatPhoneLocal(e164: string, country?: Region): string {
  const region = regionOf(country);
  const number = region && e164.startsWith('+') ? parsePhoneNumberFromString(e164) : undefined;
  return number && number.country === region && number.isPossible() ? number.formatNational() : e164;
}

/**
 * The normalized value plus the old stored forms, for `where: { phoneNumber: { in: variants } }`.
 * Unparseable input gives just the trimmed input, so odd values still match themselves.
 * The legacy-format entries (`0...`, bare digits) can go once `normalize:customer-phones` has run on production (v2 launch).
 */
export function phoneLookupVariants(
  input: string | null | undefined,
  defaultCountry?: Region
): string[] {
  const raw = String(input ?? '').trim();
  if (!raw) return [];
  const parsed = parse(raw, defaultCountry);
  if (!parsed) return [raw];
  const e164 = parsed.number;
  const local = parsed.formatNational().replace(/\D/g, ''); // 0245550103 in Ghana, 11912345678 in Brazil
  return [...new Set([e164, `0${parsed.nationalNumber}`, local, e164.slice(1), parsed.nationalNumber, raw])];
}

/** True when a search term is only digits and phone separators (so it can be matched as a phone). */
export function looksLikePhone(term: string): boolean {
  const t = term.trim();
  return PHONE_CHARS.test(t) && /\d{5,}/.test(t.replace(/\D/g, ''));
}

/**
 * The digits to `contains`-match for a partly typed local number: `024 55` gives `2455`, so it
 * also finds numbers stored as `+233245...`. Null when the term is not a local number with a leading 0.
 * Only needed while legacy-format rows exist; remove after `normalize:customer-phones` has run on production (v2 launch).
 */
export function phonePartialDigits(term: string): string | null {
  const t = term.trim();
  if (!PHONE_CHARS.test(t) || t.startsWith('+')) return null;
  const digits = t.replace(/\D/g, '');
  return /^0\d{2,}$/.test(digits) ? digits.slice(1) : null;
}

type PhoneCondition = { phoneNumber: { contains: string } | { in: string[] } };

/**
 * Extra `phoneNumber` conditions for a free-text search. Phone-like terms also match every stored
 * format of the same number; the plain `contains` match stays so partial typing keeps working.
 * Returns [] when the term has no digit (a name search), so spread it into an OR that has other branches.
 */
export function phoneSearchConditions(term: string): PhoneCondition[] {
  const t = term.trim();
  if (!/\d/.test(t)) return [];
  const conditions: PhoneCondition[] = [{ phoneNumber: { contains: t } }];
  const partial = phonePartialDigits(t);
  if (partial) conditions.push({ phoneNumber: { contains: partial } });
  if (looksLikePhone(t)) conditions.push({ phoneNumber: { in: phoneLookupVariants(t) } });
  return conditions;
}

/** One relation filter for searching orders/deliveries by customer phone, or null for a non-phone term. */
export function customerPhoneSearch(term: string): { customer: { OR: PhoneCondition[] } } | null {
  const conditions = phoneSearchConditions(term);
  return conditions.length ? { customer: { OR: conditions } } : null;
}

/**
 * Any international number in E.164 form, or null. Needs the plus sign and a country code;
 * spaces, dashes, dots and brackets are dropped. Unlike `normalizePhone` it is not limited to GH/NG.
 */
export function normalizeInternationalPhone(input: string | null | undefined): string | null {
  if (input == null) return null;
  const trimmed = String(input).trim();
  if (!/^\+[\d\s\-().]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/** A phone as the messaging layer stores it: E.164 from any digits, even for a country outside GH/NG. */
export function conversationPhone(from: string): string {
  const digits = from.replace(/\D/g, '');
  return normalizeInternationalPhone(`+${digits}`) ?? `+${digits}`;
}

/** Every stored form of a phone: E.164, local with 0, bare digits. */
export function phoneForms(phone: string): string[] {
  const digits = phone.replace(/\D/g, '');
  return Array.from(new Set([...phoneLookupVariants(phone), ...(digits ? phoneLookupVariants(`+${digits}`) : [])]));
}

/** F-355: a phone with letters is an error; fewer than 9 digits is too short unless it is a real number of the store country. Spaces, + and dashes are fine (F-362). */
export const customerPhoneError = (field: string, v: unknown): string | null => {
  const text = String(v ?? '');
  if (/[a-z]/i.test(text)) return `${field} can only have digits, spaces, + and dashes`;
  if (text.replace(/\D/g, '').length < 9 && !normalizePhone(text)) return `${field} needs at least 9 digits`;
  return null;
};
