import type { StockWarning } from '../../services/orders.service';

/** Pure helpers of the New order sheet (F-317). The order drawer's edit mode uses the stock ones too. */

export interface DraftLine {
  key: number;
  productId: number | null;
  qty: string;
  price: string;
}

const num = (text: string): number => {
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
};

export const linesSum = (lines: DraftLine[]): number =>
  lines.reduce((sum, l) => (l.productId ? sum + num(l.qty) * num(l.price) : sum), 0);

/** The total the lines and the discount give. Never below 0. */
export const computedTotal = (lines: DraftLine[], discount: string): number =>
  Math.max(0, Math.round((linesSum(lines) - num(discount)) * 100) / 100);

/** How far the typed total is from the computed one; 0 when they match to the cent. */
export const totalGap = (total: number, computed: number): number => {
  const gap = Math.round(Math.abs(total - computed) * 100) / 100;
  return gap < 0.01 ? 0 : gap;
};

export const asNumber = num;

/** Units per product, over all lines (the same product on two lines counts once). */
export const unitsByProduct = (lines: Array<{ productId: number | null; qty: string | number }>): Map<number, number> => {
  const out = new Map<number, number>();
  for (const l of lines) if (l.productId) out.set(l.productId, (out.get(l.productId) ?? 0) + (Number(l.qty) || 0));
  return out;
};

/** On hand less reserved. null: the product has no stock to count (digital) or the figure is not known. */
export const freeStock = (p: { onHandTotal?: number | null; reservedTotal?: number | null } | undefined): number | null =>
  (p?.onHandTotal == null ? null : p.onHandTotal - (p.reservedTotal ?? 0));

/** "−12 free", with a real minus sign. */
export const freeText = (free: number): string => `${free < 0 ? '−' : ''}${Math.abs(free)} free`;

/** Low stock warns and never blocks: the stock figure can be behind the real count (PRODUCT.md). Empty when there is enough. */
export const shortText = (free: number | null, units: number, verb: 'create' | 'save', extra = false): string =>
  free !== null && units > free ? `${freeText(free)} in stock, this order needs ${units}${extra ? ' more' : ''}. You can still ${verb} it. Check the stock count.` : '';

/** The end of the toast after a save with short stock: ". Stock was short: −12 free of Copybook set". */
export const shortToast = (warnings: StockWarning[]): string =>
  warnings.length > 0 ? `. Stock was short: ${warnings.map((w) => `${freeText(w.free)} of ${w.name}`).join(', ')}` : '';
