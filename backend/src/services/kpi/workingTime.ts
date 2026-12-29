/**
 * Operating hours and working minutes (M1-T22, F-755, risk 28).
 *
 * `SystemConfig.operatingHours` (Json) holds:
 *   { days: { monday: { open: '08:00', close: '20:00', enabled: true }, ... sunday: ... },
 *     firstCallTargetMinutes?: 15, queueWaitAlertMinutes?: 30 }
 * A day that is missing or has enabled=false is closed. A window is one span inside a day (open < close, 'HH:MM').
 * Stored this way (no new columns) until the Operations tab (M7) owns the screen; the keys follow F-1229.
 *
 * workingMinutesBetween counts only the minutes inside the windows, on the store-zone calendar. A start outside
 * hours begins at the next opening. With no hours (null) it counts every minute: the caller shows "Set operating hours".
 */
import { localDate, shiftYmd, startOfDay } from './dates';

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const DEFAULT_FIRST_CALL_TARGET_MINUTES = 15;
export const DEFAULT_QUEUE_WAIT_ALERT_MINUTES = 30;

export const DEFAULT_FEE_DIFFERENCE_PERCENT = 5;

export interface DayHours { open: string; close: string; enabled: boolean }
export interface OperatingHours {
  days: Partial<Record<Weekday, DayHours>>;
  firstCallTargetMinutes?: number;
  queueWaitAlertMinutes?: number;
  defaultDaysToPay?: number;
  lowStockCoverDays?: number;
  /** A payout opens one Finding when its fee differences are above this percent of its charges. */
  feeDifferencePercent?: number;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MIN_MS = 60_000;

function minutesOfDay(hhmm: string): number {
  const m = HHMM.exec(hhmm);
  return Number(m![1]) * 60 + Number(m![2]);
}

/**
 * Validates the stored or submitted shape. Returns the normalised value, or throws RangeError with a message.
 * Unknown day keys, bad 'HH:MM', close not after open, and non-positive minute settings are rejected.
 */
export function parseOperatingHours(value: unknown): OperatingHours {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new RangeError('operatingHours must be an object');
  const input = value as Record<string, unknown>;
  const days: Partial<Record<Weekday, DayHours>> = {};
  const rawDays = input.days;
  if (typeof rawDays !== 'object' || rawDays === null || Array.isArray(rawDays)) throw new RangeError('operatingHours.days must be an object');
  for (const [key, raw] of Object.entries(rawDays as Record<string, unknown>)) {
    if (!(WEEKDAYS as readonly string[]).includes(key)) throw new RangeError(`operatingHours.days: unknown day "${key}"`);
    const d = raw as Partial<DayHours> | null;
    if (typeof d !== 'object' || d === null) throw new RangeError(`operatingHours.days.${key} must be an object`);
    if (typeof d.enabled !== 'boolean') throw new RangeError(`operatingHours.days.${key}.enabled must be true or false`);
    if (typeof d.open !== 'string' || !HHMM.test(d.open) || typeof d.close !== 'string' || !HHMM.test(d.close)) {
      throw new RangeError(`operatingHours.days.${key}: open and close must be HH:MM`);
    }
    if (minutesOfDay(d.close) <= minutesOfDay(d.open)) throw new RangeError(`operatingHours.days.${key}: close must be after open`);
    days[key as Weekday] = { open: d.open, close: d.close, enabled: d.enabled };
  }
  const out: OperatingHours = { days };
  for (const key of ['firstCallTargetMinutes', 'queueWaitAlertMinutes'] as const) {
    if (input[key] === undefined) continue;
    const n = input[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new RangeError(`operatingHours.${key} must be a positive number`);
    out[key] = n;
  }
  for (const key of ['defaultDaysToPay', 'lowStockCoverDays'] as const) {
    if (input[key] === undefined) continue;
    const n = input[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
      throw new RangeError(`operatingHours.${key} must be a positive whole number`);
    }
    out[key] = n;
  }
  if (input.feeDifferencePercent !== undefined) {
    const n = input.feeDifferencePercent;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100) throw new RangeError('operatingHours.feeDifferencePercent must be a number from 0 to 100');
    out.feeDifferencePercent = n;
  }
  const { firstCallTargetMinutes: target, queueWaitAlertMinutes: alert } = out;
  if (target !== undefined && alert !== undefined && alert < target) throw new RangeError('queueWaitAlertMinutes must not be below firstCallTargetMinutes');
  return out;
}

/** The stored value parsed, or null when it is missing or bad. Use it for the settings kept beside the days. */
export function readOperatingSettings(value: unknown): OperatingHours | null {
  if (value === null || value === undefined) return null;
  try {
    return parseOperatingHours(value);
  } catch {
    return null;
  }
}

/** Same as readOperatingSettings, but hours with no open day also read as "not set" (null): every minute counts. */
export function readOperatingHours(value: unknown): OperatingHours | null {
  const hours = readOperatingSettings(value);
  return hours && Object.values(hours.days).some((d) => d?.enabled) ? hours : null;
}

/** Weekday of a local calendar day 'YYYY-MM-DD'. */
function weekdayOf(ymd: string): Weekday {
  const [y, m, d] = ymd.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/**
 * Minutes between start and end that fall inside the operating hours, in the store zone.
 * End before start counts 0 (a first call before the order was placed is a clock error, clamped). With
 * `hours` null every minute counts. Fractional minutes are kept (seconds count).
 */
export function workingMinutesBetween(start: Date, end: Date, hours: OperatingHours | null, timeZone: string): number {
  if (end <= start) return 0;
  if (!hours) return (end.getTime() - start.getTime()) / MIN_MS;

  const overlapOn = (day: string): number => {
    const window = hours.days[weekdayOf(day)];
    if (!window?.enabled) return 0;
    const midnight = startOfDay(day, timeZone).getTime();
    const open = midnight + minutesOfDay(window.open) * MIN_MS;
    const close = midnight + minutesOfDay(window.close) * MIN_MS;
    return Math.max(0, Math.min(close, end.getTime()) - Math.max(open, start.getTime()));
  };

  // Walk local calendar days from the start day to the end day.
  const lastDay = localDate(end, timeZone);
  let total = 0;
  for (let day = localDate(start, timeZone); day <= lastDay; day = shiftYmd(day, 1)) {
    total += overlapOn(day);
  }
  return total / MIN_MS;
}
