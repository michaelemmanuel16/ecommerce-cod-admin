import apiClient from './api';
import { parseMoney } from '../utils/money';
import type { SettlementStatus } from './finance-overview.service';

/** The manual partner payout API (backend partnerSettlementRoutes.ts, F-908). The client turns money strings into numbers; money goes out as a string. */

/** One order the amount would pay, oldest first. */
export interface ManualPreviewOrder {
  orderId: number;
  applied: number;
  clearsOrder: boolean;
}

/** POST /api/partner-settlements/manual/preview: the FIFO plan with no write. */
export interface ManualPayoutPreview {
  unpaidTotal: number;
  appliedAmount: number;
  unappliedAmount: number;
  leftUnpaid: number;
  orders: ManualPreviewOrder[];
}

/** POST /api/partner-settlements/manual. */
export interface ManualPayoutBody {
  partnerId: number;
  amount: string;
  /** Left out when empty: the server makes a unique one. */
  reference?: string;
  /** What the payment channel took from the transfer (decimal string). Left out when there is none. */
  transferFee?: string;
  payoutDate?: string;
  /** The link POST /api/upload returned for the receipt photo. Left out when there is none. */
  receiptUrl?: string;
}

export interface ManualPayoutSaved {
  unappliedAmount: number;
}

/** GET /api/partner-settlements/lines/:id: a saved payout line that matched no order. */
export interface PayoutLine {
  lineId: number;
  externalOrderRef: string;
  expAmount: number;
  charge: number;
  net: number;
  /** Why it did not match when the payout was saved. */
  note: string | null;
  partnerName: string;
  reference: string;
  payoutDate: string;
  heldAmount: number;
  /** Why no order can be linked to the line now, or null. */
  blockedReason: string | null;
  /** The order that fits the line now, or null. */
  suggestedOrderId: number | null;
}

/** POST /api/partner-settlements/lines/:id/link/preview: what the link would change, with no write. */
export interface LineLinkPreview {
  orderId: number;
  customerName: string | null;
  orderAmount: number;
  expAmount: number;
  feeBooked: number;
  charge: number;
  appliedToOrder: number;
  orderLeftUnpaid: number;
  heldBefore: number;
  heldAfter: number;
  statusBefore: SettlementStatus;
  statusAfter: SettlementStatus;
  shortAmount: number;
  unmatchedLinesLeft: number;
}

/** The money fields as numbers. */
const withNumbers = <T extends object>(row: T, keys: Array<keyof T>): T => ({ ...row, ...Object.fromEntries(keys.map((k) => [k, parseMoney(row[k] as never)])) });

// `quiet`: the modal shows a refusal ("This reference was used on ...") itself, so the client raises no second toast.
export const partnerSettlementsService = {
  async previewManual(partnerId: number, amount: string): Promise<ManualPayoutPreview> {
    const response = await apiClient.post('/api/partner-settlements/manual/preview', { partnerId, amount }, { quiet: true });
    return response.data.preview;
  },

  async recordManual(body: ManualPayoutBody): Promise<ManualPayoutSaved> {
    const response = await apiClient.post('/api/partner-settlements/manual', body, { quiet: true });
    return response.data.settlement;
  },

  async line(lineId: number): Promise<PayoutLine> {
    const response = await apiClient.get<{ line: PayoutLine }>(`/api/partner-settlements/lines/${lineId}`, { quiet: true });
    return withNumbers(response.data.line, ['expAmount', 'charge', 'net', 'heldAmount']);
  },

  async previewLink(lineId: number, orderId: number): Promise<LineLinkPreview> {
    const response = await apiClient.post<{ preview: LineLinkPreview }>(`/api/partner-settlements/lines/${lineId}/link/preview`, { orderId }, { quiet: true });
    return withNumbers(response.data.preview, ['orderAmount', 'expAmount', 'feeBooked', 'charge', 'appliedToOrder', 'orderLeftUnpaid', 'heldBefore', 'heldAfter', 'shortAmount']);
  },

  async linkLine(lineId: number, orderId: number): Promise<void> {
    await apiClient.post(`/api/partner-settlements/lines/${lineId}/link`, { orderId }, { quiet: true });
  },
};
