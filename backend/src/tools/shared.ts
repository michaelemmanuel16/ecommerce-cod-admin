import { z, ZodError } from 'zod';
import type { UserRole } from '@prisma/client';
import { AppError } from '../middleware/errorHandler';
import { getCurrency } from '../utils/currency';
import * as Money from '../utils/money';
import { endOfDay, getStoreTimeZone, localDate, monthRange, parseBound, parseYmd, shiftYmd, startOfDay } from '../services/kpi/dates';

/**
 * Helpers the tool files share. They turn plain Errors into AppErrors: runTool shows an AppError message to the
 * caller and hides any other message behind a generic one.
 */

/** Cursor from a tool call to a row id. A bad cursor is a 400 with the old message. */
export function cursorId(cursor: string | undefined): number | undefined {
  if (!cursor) return undefined;
  try {
    return decodeCursor(cursor);
  } catch (err) {
    throw new AppError((err as Error).message, 400);
  }
}

/** Store-zone range [from, to) for a period (see getStoreRange). A missing or bad bound is a 400. */
export function storeRange(period: string, dateFrom?: string, dateTo?: string): { from: Date; to: Date } {
  try {
    return getStoreRange(period, dateFrom, dateTo);
  } catch (err) {
    throw new AppError((err as Error).message, 400);
  }
}

/** `limit` field of a paged tool: 1 to 100, 25 by default. */
export const limitField = z.number().int().min(1).max(100).default(25);

/** A store-zone day, YYYY-MM-DD. Use `.optional()` where it is not required. */
export const ymdField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** `period` field of a tool: today, week and month, plus custom (with dateFrom and dateTo) when `withCustom`. */
export const periodField = (withCustom: boolean, defaultPeriod: 'today' | 'month' = 'today') =>
  withCustom
    ? z.enum(['today', 'week', 'month', 'custom']).default(defaultPeriod)
    : z.enum(['today', 'week', 'month']).default(defaultPeriod);

/** A failed zod parse as one line: `path: message; path: message`. An issue with no path shows `emptyPath`. */
export function formatIssues(error: ZodError, emptyPath = 'input'): string {
  return error.issues.map((i) => `${i.path.join('.') || emptyPath}: ${i.message}`).join('; ');
}

/** Tool output that carries money: the tenant currency code first, money fields as 2-decimal strings. */
export async function withCurrency<T extends Record<string, unknown>>(data: T): Promise<{ currency: string } & T> {
  return { currency: await getCurrency(), ...data };
}

/** `next page` marker: the id of the last row when there is a further page. */
export function nextCursorOf(rows: Array<{ id: number }>, hasMore: boolean): string | undefined {
  return hasMore ? encodeCursor(rows[rows.length - 1].id) : undefined;
}

function encodeCursor(id: number): string {
  return Buffer.from(JSON.stringify({ id })).toString('base64');
}

function decodeCursor(cursor: string): number {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64').toString('utf8'));
    if (typeof decoded.id !== 'number' || !Number.isInteger(decoded.id) || decoded.id < 1) {
      throw new Error('Invalid cursor: id must be a positive integer');
    }
    return decoded.id;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Invalid cursor')) throw e;
    throw new Error('Invalid cursor format');
  }
}

/**
 * Store-zone range [from, to) for the KPI layer (kpi/dates.ts). `to` is exclusive: a date-only `dateTo` is the END of
 * that day, so dateFrom 2026-10-01 and dateTo 2026-10-17 means 1 to 17 October. Periods end at the end of today.
 *   today  = today; week = the last 7 days and today; month = the 1st of this month to today.
 */
function getStoreRange(period: string, dateFrom?: string, dateTo?: string): { from: Date; to: Date } {
  const zone = getStoreTimeZone();
  const today = localDate(new Date(), zone);
  let from: Date;
  switch (period) {
    case 'today':
      from = startOfDay(today, zone);
      break;
    case 'week':
      from = startOfDay(shiftYmd(today, -7), zone);
      break;
    case 'month': {
      const { year, month } = parseYmd(today);
      from = monthRange(year, month, zone).from;
      break;
    }
    case 'custom':
      if (!dateFrom) throw new Error('dateFrom is required for custom period');
      from = parseBound(dateFrom, 'from', zone);
      break;
    default:
      throw new Error(`Invalid period: ${period}`);
  }
  return { from, to: dateTo ? parseBound(dateTo, 'to', zone) : endOfDay(today, zone) };
}

/** The `dateRange` field of a tool result for [from, to): ISO instants, the end as the last instant inside the range (the old tools showed an inclusive end). */
export function dateRangeOut(from: Date, to: Date): { from: string; to: string } {
  return { from: from.toISOString(), to: new Date(to.getTime() - 1).toISOString() };
}

/**
 * Money input of a write tool: a number or a plain decimal string, 0 or more, inside the money range. The service parses it again
 * (Money.tryParse), which reads a value out of range as "nothing sent": the range check here keeps a huge cost from becoming a silent 0.
 */
export const moneyField = z.union([z.number().min(0), z.string().trim().regex(/^\d+(\.\d+)?$/, 'must be a number, 0 or more')])
  .refine((v) => Money.tryParse(typeof v === 'string' ? v.trim() : v) !== null, 'must be a number below 1e15');

/** The signed-in-user shape the order and stock services want, for an agent's call. The role is the agent user's base role (the tool's permission cell was checked already). */
export function requesterOf(ctx: { actorId: number; access?: { baseRole: string | null } }): { id: number; role: UserRole } {
  return { id: ctx.actorId, role: (ctx.access?.baseRole ?? 'admin') as UserRole };
}

/** The largest value of a database Int column. A bigger id is refused here, with a plain message, instead of failing in the query. */
export const INT_MAX = 2147483647;

/** A database id in a tool input. */
export const idField = z.number().int().positive().max(INT_MAX);

/** A unit count in a tool input (stock, shipment). Capped well under the Int column, so adding it to a level cannot overflow. */
export const QUANTITY_MAX = 100_000_000;

/** An exchange rate in a tool input: store currency per 1 unit of the other currency. */
export const fxRateField = z.union([z.number().gt(0), z.string().trim().regex(/^\d+(\.\d+)?$/)]);

/**
 * A YYYY-MM-DD day as a date at 00:00 UTC. JS silently rolls an impossible day into the next month (2026-02-30 -> 2026-03-02),
 * which would post to the wrong accounting period, so the value is round-tripped and a day that changes is a 400.
 */
export function ymdToUtcDate(value: string, label: string): Date {
  const day = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) throw new AppError(`${label} "${value}" is not a valid calendar date`, 400);
  return day;
}
