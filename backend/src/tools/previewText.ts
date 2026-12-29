import type { ToolPreview } from './registry';
import { getCurrency } from '../utils/currency';

/**
 * M12-T15 (B1): plain text for what a write would change. The owner reads it on a card in the Inbox and the chat agent reads it in the
 * answer, so it is made here, once, and not by each screen.
 *  - `moneyFormatter` is the server twin of the app's `formatMoney` (frontend/src/utils/money.ts): the same Intl call, so "GH₵200" and "GH₵12.50".
 *  - `plainPreview` runs on every preview in the confirm gate: it keeps only what a store owner knows, with words for labels.
 */

export type MoneyFormat = (amount: string | number | null | undefined, currency?: string) => string;

/** A formatter for the tenant currency (or the currency given per call). Whole amounts drop the cents, as the app does. */
export async function moneyFormatter(): Promise<MoneyFormat> {
  const store = await getCurrency();
  return (amount, currency = store) => {
    const value = Number(amount ?? 0);
    const whole = Number.isInteger(value) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {};
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...whole }).format(value);
    } catch {
      return `${currency} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, ...whole }).format(value)}`;
    }
  };
}

/** "found_extra_stock" -> "found extra stock"; "totalAmount" -> "total amount". */
export const words = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();

/** ['a', 'b', 'c'] -> "a, b and c". */
export const andList = (items: readonly string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const MONEY_KEYS = new Set([
  'amount', 'totalAmount', 'discount', 'cashHeld', 'payoutAmount', 'matchedNet', 'unmatchedNet', 'appliedToCollections', 'heldAsUnapplied',
  'coversOpenCollections', 'excess', 'claimAmount', 'landedCostPerUnit', 'collectedAmount', 'totalCost', 'totalCostStore', 'matchedOrdersOpenCash',
  'deliveryFee', 'appliedToOrder', 'orderLeftUnpaid',
]);
/** Fields whose value is a short code ("pending_confirmation", "found_extra_stock"): shown in words. */
const CODE_KEYS = new Set(['status', 'reason', 'paidFrom', 'depositMethod', 'type']);
/** Fields the owner does not read: ids, where it came from, the accounting detail (the summary says it in words). */
const HIDDEN_KEYS = new Set(['id', 'source', 'subjectType', 'accounting']);
const isHidden = (key: string) => HIDDEN_KEYS.has(key) || /Ids?$/.test(key);

/** Labels that read better than the field name. */
const LABELS: Record<string, string> = {
  totalCostStore: 'Total cost in store currency', matchedOrdersOpenCash: 'Open cash on the matched orders', coversOpenCollections: 'Covers open collections',
};
const labelOf = (key: string) => LABELS[key] ?? sentence(words(key));

const DROP = Symbol('drop');
type Plain = string | number | boolean | Plain[] | { [k: string]: Plain } | typeof DROP;

const isNumeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()));
function sentence(s: string): string { return `${s.charAt(0).toUpperCase()}${s.slice(1)}`; }
const isStockLine = (v: unknown): v is { location: string; product: string; quantity: number; inTransit?: number } =>
  typeof v === 'object' && v !== null && typeof (v as { location?: unknown }).location === 'string' && typeof (v as { product?: unknown }).product === 'string';

function plain(value: unknown, key: string | undefined, fmt: MoneyFormat, nested: boolean): Plain {
  if (value === null || value === undefined || value === '') return DROP;
  if (Array.isArray(value)) {
    if (value.length === 0) return DROP;
    if (value.every(isStockLine)) {
      return value.map((l) => `${l.quantity} ${l.product} at ${l.location}${l.inTransit ? `, ${l.inTransit} in transit` : ''}`);
    }
    // A list of records (matched lines, ...): the count says it
    if (value.some((v) => typeof v === 'object' && v !== null)) return String(value.length);
    return value.map(String).join(', ');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // A person, product or place nested in a field: its name
    if (nested && typeof record.name === 'string') return record.name;
    const out: Record<string, Plain> = {};
    for (const [k, v] of Object.entries(record)) {
      if (isHidden(k)) continue;
      const p = plain(v, k, fmt, true);
      if (p !== DROP) out[labelOf(k)] = p;
    }
    if (Object.keys(out).length === 0) return DROP;
    // A nested record reads as one line
    return nested ? Object.entries(out).map(([k, v]) => `${k.toLowerCase()} ${Array.isArray(v) ? v.join(', ') : String(v)}`).join(', ') : out;
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (key && MONEY_KEYS.has(key) && isNumeric(value)) return fmt(value as string | number);
  if (key && CODE_KEYS.has(key) && typeof value === 'string' && /^[a-z]+(_[a-z]+)*$/.test(value)) return sentence(words(value));
  return value as string | number;
}

/** The before and after of a preview in words: no ids, no empty values, no source, money with the currency sign. */
export function plainPreview(preview: ToolPreview, fmt: MoneyFormat): ToolPreview {
  const side = (v: unknown) => {
    const p = plain(v, undefined, fmt, false);
    return p === DROP ? undefined : p;
  };
  return { summary: preview.summary, before: side(preview.before), after: side(preview.after) };
}
