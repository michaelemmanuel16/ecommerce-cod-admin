import type { Finding, FindingItem, FindingStatus, FindingType } from '../../services/findings.service';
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
  charge_variance: 'Charges differ from fee rules',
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

/** "Logiswift 26 Dec: 2 lines to check". The extra deposit of a payout with lines to check is the same money, so the lines say it. */
export function payoutTitle(item: { payout: NonNullable<FindingItem['payout']>; findings: Finding[] }): string {
  const lines = item.findings.filter((f) => f.type === 'unmatched_line');
  const toCheck = lines.some((f) => f.status === 'open');
  const others = [...new Set(item.findings.map((f) => f.type))].filter((t) => t !== 'unmatched_line' && !(t === 'excess_deposit' && lines.length > 0));
  const parts = [
    ...(lines.length > 0 ? [`${lines.length} ${lines.length === 1 ? 'line' : 'lines'} ${toCheck ? 'to check' : 'not matched'}`] : []),
    ...others.map((t) => TYPE_LABEL[t].charAt(0).toLowerCase() + TYPE_LABEL[t].slice(1)),
  ];
  return `${item.payout.partnerName} ${dayLabel(item.payout.payoutDate)}: ${parts.join(', ')}`;
}

/** The fee screen of the partner a "Delivery fee rule missing" Finding is about. Its subject is "<partner id>:<outcome or day>". */
export function feeScreenOf(f: Pick<Finding, 'type' | 'subjectType' | 'subjectId'>): string | null {
  const partnerId = Number.parseInt(f.subjectId, 10);
  return f.type === 'fee_rule_missing' && f.subjectType === 'delivery_partner' && partnerId > 0 ? `/deliveries?partner=${partnerId}&open=fees` : null;
}
