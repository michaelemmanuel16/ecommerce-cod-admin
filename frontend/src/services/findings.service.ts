import apiClient from './api';
import { parseMoney } from '../utils/money';

/** The Findings API (backend findingRoutes.ts, M5-T08, F-909). */

export const FINDING_TYPES = [
  'ledger_gap', 'stock_gap', 'short_pay', 'cash_gap', 'unpaid_term', 'repeat_refuser', 'payment_unmatched', 'ledger_post_failed',
  'paystack_unsettled', 'fee_rule_missing', 'unmatched_line', 'charge_variance', 'over_pay', 'excess_deposit', 'negative_cash_held',
  'verify_exceeds_cash_held',
] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export type FindingStatus = 'open' | 'explained' | 'closed' | 'written_off';

export interface Finding {
  id: number;
  type: FindingType;
  status: FindingStatus;
  subjectType: string;
  subjectId: string;
  amount: number | null;
  note: string | null;
  explanation: string | null;
  assigneeId: number | null;
  assignee: { id: number; name: string } | null;
  resolvedById: number | null;
  resolvedAt: string | null;
  createdAt: string;
}

/** One row of work: a payout with its Findings inside, or one Finding that came from no payout. */
export interface FindingItem {
  key: string;
  payout: { id: number; reference: string; partnerName: string; payoutDate: string; heldAmount: number } | null;
  findings: Finding[];
}

export interface FindingItems {
  items: FindingItem[];
  pagination: { page: number; limit: number; total: number; pages: number };
}

export interface FindingFilters {
  type?: FindingType;
  status?: FindingStatus;
  /** A user id, or 'none' for the unassigned. */
  assigneeId?: number | 'none';
  page?: number;
  limit?: number;
}

/** PATCH body: assign, or explain / write off with a note. */
export interface FindingChange {
  assigneeId?: number | null;
  status?: 'explained' | 'written_off';
  explanation?: string;
}

export type LedgerGapReasonCode = 'date_moved' | 'not_booked' | 'booked_not_delivered' | 'amount_differs' | 'no_order' | 'other';

/** One order (or ledger entry with no order) behind a ledger gap day. Amounts are in the store currency. */
export interface LedgerGapLine {
  orderId: number | null;
  orderRef: string | null;
  status: string | null;
  orderAmount: number;
  ledgerAmount: number;
  difference: number;
  /** Store-zone day, YYYY-MM-DD. */
  deliveryDate: string | null;
  ledgerEntryDates: string[];
  reason: { code: LedgerGapReasonCode; text: string };
}

export interface LedgerGapDetail {
  day: string;
  orderRevenue: number;
  ledgerRevenue: number;
  gap: number;
  lines: LedgerGapLine[];
}

const row = (f: Finding): Finding => ({ ...f, amount: f.amount === null || f.amount === undefined ? null : parseMoney(f.amount) });

export const findingsService = {
  async list(filters: FindingFilters): Promise<FindingItems> {
    const { data } = await apiClient.get<FindingItems>('/api/findings/items', { params: filters, quiet: true, skipCache: true });
    return {
      items: data.items.map((i) => ({ ...i, payout: i.payout && { ...i.payout, heldAmount: parseMoney(i.payout.heldAmount) }, findings: i.findings.map(row) })),
      pagination: data.pagination,
    };
  },

  /** "Accept all" of one payout: explains exactly these Findings. It never writes off money. */
  async acceptPayout(payoutId: number, findingIds: number[], explanation: string): Promise<void> {
    await apiClient.post(`/api/findings/payouts/${payoutId}/accept`, { findingIds, explanation }, { quiet: true });
  },

  /** GET /api/findings/:id/detail: the orders behind a ledger_gap Finding. */
  async detail(id: number): Promise<LedgerGapDetail> {
    const { data } = await apiClient.get<LedgerGapDetail>(`/api/findings/${id}/detail`, { quiet: true });
    return {
      day: data.day,
      orderRevenue: parseMoney(data.orderRevenue),
      ledgerRevenue: parseMoney(data.ledgerRevenue),
      gap: parseMoney(data.gap),
      lines: data.lines.map((l) => ({ ...l, orderAmount: parseMoney(l.orderAmount), ledgerAmount: parseMoney(l.ledgerAmount), difference: parseMoney(l.difference) })),
    };
  },

  async update(id: number, change: FindingChange): Promise<Finding> {
    const { data } = await apiClient.patch<{ finding: Finding }>(`/api/findings/${id}`, change, { quiet: true });
    return row(data.finding);
  },
};

export interface Assignee {
  id: number;
  name: string;
}

/** The people a Finding can be given to (GET /api/users, owner, admin and manager only). A refused call gives an empty list. */
export async function findingAssignees(): Promise<Assignee[]> {
  try {
    const { data } = await apiClient.get<{ users: Array<{ id: number; firstName: string; lastName: string; isActive?: boolean }> }>('/api/users', { params: { isActive: true, limit: 100 }, quiet: true });
    return data.users.filter((u) => u.isActive !== false).map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }));
  } catch {
    return [];
  }
}
