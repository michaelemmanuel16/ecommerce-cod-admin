import { format, formatDistance, formatRelative } from 'date-fns';
import { useConfigStore } from '../stores/configStore';
import { formatMoney, parseMoney } from './money';
import { getCurrencySymbol } from './countries';

/** The store currency from config (F-100, O5). 'USD' until the config loads. */
export const getStoreCurrency = (): string => useConfigStore.getState().currency || 'USD';

/**
 * The one money formatter. Amount in the store currency by default; pass `currency` for a record that has its own.
 * An unknown or malformed code never throws: it shows "XYZ 1,234.50". Whole amounts drop the cents.
 * The formatting itself is `formatMoney` in ./money, which the public checkout and the embed use without the admin app's stores.
 */
export const formatCurrency = (amount: string | number | null | undefined, currency?: string): string =>
  formatMoney(amount, currency || getStoreCurrency());

/** The sign of a currency alone ("GH₵"), from the same Intl formatter as `formatCurrency`. The store currency by default. */
export const currencySymbol = (currency: string = getStoreCurrency()): string => {
  try {
    const parts = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
    return parts.find((p) => p.type === 'currency')?.value ?? currency;
  } catch {
    return currency;
  }
};

/** "₦112 = GH₵1": the rate used, `rate` = units of `foreign` for 1 unit of the store currency on that day. */
export const formatRateUsed = (foreign: string, rate: number, store: string = getStoreCurrency()): string =>
  `${getCurrencySymbol(foreign)}${new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(rate)} = ${getCurrencySymbol(store)}1`;

/**
 * An amount in another currency (for example Meta ad spend in NGN) shown in the store currency at that day's rate.
 * `text` is the converted amount; `rateText` is the rate used, for the page to show next to it ("₦112 = GH₵1").
 * Without a usable rate the amount stays in its own currency and `rateText` is empty, so nothing is converted on a guess.
 */
export const formatConverted = (
  amount: string | number | null | undefined,
  foreign: string,
  rate: number | null | undefined,
  store: string = getStoreCurrency(),
): { text: string; rateText: string } => {
  if (foreign === store) return { text: formatCurrency(amount, store), rateText: '' };
  if (!rate || !Number.isFinite(rate) || rate <= 0) return { text: formatCurrency(amount, foreign), rateText: '' };
  return { text: formatCurrency(parseMoney(amount) / rate, store), rateText: formatRateUsed(foreign, rate, store) };
};

export const formatNumber = (value: number): string => {
  return new Intl.NumberFormat('en-US').format(value);
};

export const formatDate = (date: string | Date, formatStr: string = 'MMM dd, yyyy'): string => {
  return format(new Date(date), formatStr);
};

/** Today as YYYY-MM-DD in the store's time zone (toISOString is UTC and gives yesterday or tomorrow near midnight in other zones). */
export const todayYmd = (now: Date = new Date()): string => storeDay(now);

/** The store's time zone (Settings > Business) as the order timeline, drawer and exports show it; UTC until the config loads. */
export const getStoreZone = (): string => useConfigStore.getState().timeZone || 'UTC';

/** "04:46" in store time, never the browser's zone, so a screen and the order timeline show the same minute. */
export function storeClock(iso: string | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-GB', { timeZone: getStoreZone(), hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "1 Dec 2026, 04:46" in store time. */
export function storeDateTime(iso: string | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { timeZone: getStoreZone(), day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "1 Dec 2026" in store time. */
export function storeDate(iso: string | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { timeZone: getStoreZone(), day: 'numeric', month: 'short', year: 'numeric' });
}

/** The calendar day of `now` in store time as numbers (month 0-11, like Date), for the date-range presets. */
export function storeDayParts(now: Date = new Date()): { y: number; m: number; d: number } {
  const [y, m, d] = storeDay(now).split('-').map(Number);
  return { y, m: m - 1, d };
}

/** A day in store time: "2026-12-01" (the start of the store day is what the API reads for a date-only value). */
export function storeDay(d: string | Date = new Date()): string {
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: getStoreZone() }).format(dt);
}

/** "Tue, 1 Dec": the store day, for a screen header. */
export function storeDayLabel(d: Date = new Date()): string {
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { timeZone: getStoreZone(), weekday: 'short', day: 'numeric', month: 'short' });
}

/** "14 Oct, 09:42": day, short month and 24-hour time, for a log row, a bubble time or an activity line. */
export function formatStamp(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const formatDateTime = (date: string | Date): string => {
  return format(new Date(date), 'MMM dd, yyyy HH:mm');
};

export const formatRelativeTime = (date: string | Date): string => {
  return formatDistance(new Date(date), new Date(), { addSuffix: true });
};

export const formatRelativeDate = (date: string | Date): string => {
  return formatRelative(new Date(date), new Date());
};

export const formatPhone = (phone: string): string => {
  const cleaned = phone.replace(/\D/g, '');
  const match = cleaned.match(/^(\d{3})(\d{3})(\d{4})$/);
  if (match) {
    return '(' + match[1] + ') ' + match[2] + '-' + match[3];
  }
  return phone;
};

// Local display for a stored E.164 phone (F-362), same rule as backend formatPhoneLocal.
export { formatPhoneLocal } from './phone';

export const formatPercentage = (value: number, decimals: number = 1): string => {
  return `${value.toFixed(decimals)}%`;
};

export const truncate = (str: string, maxLength: number): string => {
  if (str.length <= maxLength) return str;
  return str.substring(0, maxLength) + '...';
};
