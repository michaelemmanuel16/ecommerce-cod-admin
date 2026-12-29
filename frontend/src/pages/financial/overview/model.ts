import { format } from 'date-fns';
import { formatCurrency } from '../../../utils/format';
import { NOT_AVAILABLE, type Amount, type ReconRow, type TileKey } from '../../../services/finance-overview.service';
import { plural, shortDay } from '../../dashboard/format';

export const TILE_ORDER: TileKey[] = ['deliveredRevenue', 'cashReceived', 'cashOutstanding', 'netMargin', 'profitPerOrder', 'cashRunway'];

/** The one empty-value form on Finance screens: a dash. The API's "n/a" is shown as this. */
export const EMPTY = '—';

export const money = (v: Amount | null | undefined, currency: string) =>
  v === null || v === undefined || v === NOT_AVAILABLE ? EMPTY : formatCurrency(v, currency);

/** "-16%" or a dash. The API sends one decimal; the page shows whole percent, rounded away from zero. */
export const wholePct = (v: Amount): string => (typeof v === 'number' ? `${v < 0 ? '-' : ''}${Math.round(Math.abs(v))}%` : EMPTY);

export const dayRange = (from: string, to: string) => (from === to ? shortDay(from) : `${shortDay(from)} to ${shortDay(to)}`);

/** The Finance range can hold the store default's end of day as an instant; the overview API and the partner list take store days. */
export const asDay = (v: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : format(new Date(v), 'yyyy-MM-dd'));

/** Whether a range is one calendar month from its first day, either whole or up to `today` (the Finance default, this month to date). */
export function isMonthRange(range: { from: string; to: string }, today: string): boolean {
  if (!range.from.endsWith('-01') || range.from.slice(0, 7) !== range.to.slice(0, 7)) return false;
  const [y, m] = range.from.split('-').map(Number);
  return range.to === today || range.to === format(new Date(y, m, 0), 'yyyy-MM-dd');
}

/** "Fees GH₵25 above the rule on 5 orders": the fee differences the payout brought, so an accepted charge is never hidden. */
export function feeText(d: ReconRow['feeDifference'], currency: string): string {
  const [total, net] = [Number(d.total), Number(d.net)];
  const side = net === total ? 'above' : net === -total ? 'below' : 'above and below';
  return `Fees ${money(d.total, currency)} ${side} the rule on ${plural(d.lines, 'order')}`;
}
