import type { Finding, FindingStatus, FindingType } from '../../services/findings.service';
import type { TagTone } from '../../components/ui-v2';
import { formatCurrency } from '../../utils/format';

export const TYPE_LABEL: Record<FindingType, string> = {
  ledger_gap: 'Ledger gap',
  stock_gap: 'Stock gap',
  short_pay: 'Short payment',
  cash_gap: 'Cash gap',
  unpaid_term: 'Unpaid past terms',
  repeat_refuser: 'Repeat refuser',
  payment_unmatched: 'Payment not matched',
  ledger_post_failed: 'Ledger post failed',
  paystack_unsettled: 'Paystack not settled',
  fee_rule_missing: 'Delivery fee rule missing',
  unmatched_line: 'Payout line not matched',
  charge_variance: 'Charge differs from fee rule',
  over_pay: 'Paid more than expected',
  excess_deposit: 'Extra deposit',
  negative_cash_held: 'Cash held below zero',
  verify_exceeds_cash_held: 'Verify refused: above cash held',
};

export const STATUS_LABEL: Record<FindingStatus, string> = { open: 'Open', explained: 'Explained', closed: 'Closed', written_off: 'Written off' };
export const STATUS_TONE: Record<FindingStatus, TagTone> = { open: 'warn', explained: 'ok', closed: 'n', written_off: 'v' };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-09" -> "9 Dec". Read from the text, never through a Date, so no time zone moves the day. */
export function dayLabel(ymd: string): string {
  const [, month, day] = ymd.split('-').map(Number);
  return month >= 1 && month <= 12 && day ? `${day} ${MONTHS[month - 1]}` : ymd;
}

/** The title of a Finding row: "Ledger gap · 9 Dec" for a ledger gap, the type label for the rest. */
export function findingTitle(f: Pick<Finding, 'type' | 'subjectId'>): string {
  return f.type === 'ledger_gap' ? `${TYPE_LABEL.ledger_gap} · ${dayLabel(f.subjectId)}` : TYPE_LABEL[f.type];
}

/** One plain line for a ledger gap: which side holds the money. Positive amount = orders above the books. */
export function ledgerGapExplanation(amount: number | null): string | null {
  if (amount === null || amount === 0) return null;
  const money = formatCurrency(Math.abs(amount));
  return amount > 0 ? `${money} delivered but missing from the books` : `${money} in the books but no delivered order matches`;
}
