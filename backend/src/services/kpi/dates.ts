/**
 * Store-zone date helpers for the KPI layer (M1-T15, F-250, risk #28).
 *
 * "Today", a month and a cohort day are boundaries in the store's time zone, never in the server's.
 * Ranges are [from, to): `from` inclusive, `to` exclusive, as UTC instants. No dependency: the zone
 * offset comes from Intl, so the helpers work for any IANA zone (including ones with daylight saving).
 *
 * Time zone source: the tenant's own setting (SystemConfig.timeZone, Settings > Business), read through the store settings
 * cache (utils/storeSettings). A tenant whose zone is not known yet gets UTC, never a country's zone. Every helper takes
 * `zone` as a required argument, so getStoreTimeZone is the only place that knows where the zone comes from.
 */
import { FALLBACK_TIME_ZONE, storeTimeZoneOf } from '../../utils/storeSettings';

/** The zone nightly jobs are scheduled in (their cron times are UTC) and the answer when a tenant's zone is not known. */
export const DEFAULT_TIME_ZONE = FALLBACK_TIME_ZONE;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Time zone of a tenant: its Settings > Business zone, UTC when not known yet. Without an id, the tenant of the request. */
export function getStoreTimeZone(tenantId?: string | null): string {
  return storeTimeZoneOf(tenantId);
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a zone. */
function zonedParts(instant: Date, zone: string) {
  const p: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, second: p.second };
}

/** Wall-clock hour (0-23) of an instant in a zone. */
export function hourInZone(instant: Date, zone: string): number {
  return zonedParts(instant, zone).hour;
}

/** Zone offset from UTC in ms at an instant (positive east of Greenwich). */
function offsetMs(instant: Date, zone: string): number {
  const p = zonedParts(instant, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The UTC instant at which the zone's wall clock shows y-m-d 00:00 (month 1-12). Handles day overflow. */
function localMidnight(year: number, month: number, day: number, zone: string): Date {
  const naive = Date.UTC(year, month - 1, day);
  // The offset at the guess may differ from the offset at the real instant on a daylight-saving day: iterate once more.
  let guess = naive - offsetMs(new Date(naive), zone);
  guess = naive - offsetMs(new Date(guess), zone);
  return new Date(guess);
}

/** Local calendar date 'YYYY-MM-DD' of an instant in the zone. */
export function localDate(instant: Date, zone: string): string {
  const p = zonedParts(instant, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Local date and time 'YYYY-MM-DD HH:mm' of an instant in the zone. */
export function localDateTime(instant: Date, zone: string): string {
  const p = zonedParts(instant, zone);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${localDate(instant, zone)} ${two(p.hour)}:${two(p.minute)}`;
}

/** The month of `now` in the store zone, 'YYYY-MM'. */
export const currentMonth = (now: Date = new Date(), zone: string = getStoreTimeZone()): string => localDate(now, zone).slice(0, 7);

/** UTC calendar date 'YYYY-MM-DD' of an instant (a Postgres DATE column read as UTC midnight). */
export const ymdOfUtc = (instant: Date): string => localDate(instant, 'UTC');

/** The UTC midnight of 'YYYY-MM-DD': the value a Postgres DATE column holds and Prisma reads back. */
export const utcDateOfYmd = (ymd: string): Date => new Date(`${ymd}T00:00:00.000Z`);

/** UTC midnight of a calendar day (month 1-12; day 1 by default): the value of a Postgres DATE column. */
export const utcDate = (year: number, month: number, day = 1): Date => new Date(Date.UTC(year, month - 1, day));

/** A date as YYYY-MM-DD (shape only; parseYmd checks it is a real day). */
export const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseYmd(ymd: string): { year: number; month: number; day: number } {
  const m = YMD.exec(ymd);
  if (!m) throw new RangeError(`Expected a date as YYYY-MM-DD, got ${JSON.stringify(ymd)}`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`Not a real calendar date: ${ymd}`);
  }
  return { year, month, day };
}

/** Start of the local day 'YYYY-MM-DD', as a UTC instant. */
export function startOfDay(ymd: string, zone: string): Date {
  const { year, month, day } = parseYmd(ymd);
  return localMidnight(year, month, day, zone);
}

/** End of the local day (exclusive): the start of the next local day. */
export function endOfDay(ymd: string, zone: string): Date {
  const { year, month, day } = parseYmd(ymd);
  return localMidnight(year, month, day + 1, zone);
}

/** Days in a calendar month (month 1-12). October is 31, September 30, February 28 or 29. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A month as YYYY-MM (month 01-12). */
export const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The year and month of a 'YYYY-MM' string, or null when it is not one. */
export function parseMonth(value: string): { year: number; month: number } | null {
  const m = MONTH_RE.exec(value);
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

/** 'YYYY-MM' moved by `delta` months (negative = earlier): shiftMonth('2026-01', -1) is '2025-12'. */
export function shiftMonth(value: string, delta: number): string {
  const { year, month } = parseMonth(value) ?? parseYmd(`${value}-01`);
  return new Date(Date.UTC(year, month - 1 + delta, 1)).toISOString().slice(0, 7);
}

/** [from, to) of a local calendar month (month 1-12). */
export function monthRange(year: number, month: number, zone: string) {
  return { from: localMidnight(year, month, 1, zone), to: localMidnight(year, month + 1, 1, zone) };
}

/**
 * The Monday-to-Sunday week that holds a local day: its first and last day ('YYYY-MM-DD') and [from, to) as instants.
 */
export function weekRange(ymd: string, zone: string) {
  const { year, month, day } = parseYmd(ymd);
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const monday = shiftYmd(ymd, dayOfWeek === 0 ? -6 : 1 - dayOfWeek);
  const sunday = shiftYmd(monday, 6);
  return { monday, sunday, from: startOfDay(monday, zone), to: endOfDay(sunday, zone) };
}

/**
 * Turn a query value into a range bound.
 *  - 'YYYY-MM-DD' is a local calendar day. As `from` it is the start of that day. As `to` it is the END of
 *    that day (exclusive bound = start of the next day), so "from=2026-10-01&to=2026-10-17" means 1 to 17 October.
 *  - Anything else must be an ISO 8601 instant and is used as given: [from, to) exactly.
 */
export function parseBound(value: string, edge: 'from' | 'to', zone: string): Date {
  if (YMD.test(value)) return edge === 'from' ? startOfDay(value, zone) : endOfDay(value, zone);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Not a date: ${JSON.stringify(value)}`);
  return d;
}

/**
 * Like parseBound, for queries that keep an inclusive `lte` on the end: a date-only `to` is the LAST millisecond of
 * that store day. An ISO instant is used as given. With `snapToDay`, an ISO `to` is moved to the last millisecond of
 * its store day (for reports that always cover whole days).
 */
export function parseInclusiveBound(value: string, edge: 'from' | 'to', zone: string, opts?: { snapToDay?: boolean }): Date {
  const bound = parseBound(value, edge, zone);
  if (edge === 'from') return bound;
  if (YMD.test(value)) return new Date(bound.getTime() - 1);
  return opts?.snapToDay ? new Date(endOfDay(localDate(bound, zone), zone).getTime() - 1) : bound;
}

/** Add whole days to an instant (no zone arithmetic: 24 h each). For "30 days after placement". */
export function addDays(instant: Date, days: number): Date {
  return new Date(instant.getTime() + days * DAY_MS);
}

/** Add whole calendar days to a 'YYYY-MM-DD' date (no time zone involved). */
export function shiftYmd(ymd: string, days: number): string {
  const { year, month, day } = parseYmd(ymd);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * KPI range [from, to) for optional filter dates. No start means all time. `end` is an INCLUSIVE bound (an end-of-day
 * instant), so `to` is end + 1 ms. No end means "up to now": a day ahead, so nothing placed today is cut off.
 */
export function kpiWindow(start?: Date, end?: Date): { from: Date; to: Date } {
  return {
    from: start ?? new Date(0),
    to: end ? new Date(end.getTime() + 1) : new Date(Date.now() + DAY_MS),
  };
}
