import { z } from 'zod';
import * as Money from '../utils/money';
import { parseYmd, utcDateOfYmd } from '../services/kpi/dates';
import { isUploadedFileUrl } from '../utils/uploadedFileUrl';

/**
 * Input of "record partner payout" (F-906), one format for the API route and the MCP tool `partner_payout_record`.
 * It carries no partner-specific field: any outside agent can send it for any delivery partner.
 *
 *   { partnerId, payoutDate, payoutAmount, reference, currency?, notes?,
 *     lines: [{ externalOrderRef, orderId?, expAmount, charge? }] }
 *
 * - `payoutAmount`: the lump sum the partner paid (cash collected minus its charges). Above 0.
 * - `lines`: the paid-order list, 1 to MAX_PAYOUT_LINES rows. `expAmount` is the cash the partner collected on the order,
 *   `charge` what it kept as its fee (0 or more, default 0).
 * - Matching: by `orderId`, else by the order number in `externalOrderRef` (`1042`, `#1042`), else by the order's external
 *   id, else by customer phone and `expAmount` (a phone in `externalOrderRef`). The CodAdmin order id is the safest key.
 * - `reference`: the partner's payment reference. The same reference for the same partner returns the first result.
 * - `currency`: optional; when sent it must be the store currency.
 * Money is a number or a plain decimal string.
 */
export const MAX_PAYOUT_LINES = 500;
/** Entries one payout to a person (rep or delivery agent) may tick: `entryIds` of POST /api/payouts. */
export const MAX_PAYOUT_ENTRIES = 1000;

const money = (label: string, opts: { min: 'positive' | 'zero' }) =>
  z.union([z.number(), z.string()]).transform((v, ctx) => {
    const m = Money.tryParse(typeof v === 'string' ? v.trim() : v);
    if (!m) { ctx.addIssue({ code: 'custom', message: `${label} must be a number` }); return z.NEVER; }
    if (opts.min === 'positive' ? m.lte(0) : m.lt(0)) {
      ctx.addIssue({ code: 'custom', message: opts.min === 'positive' ? `${label} must be above 0` : `${label} cannot be negative` });
      return z.NEVER;
    }
    return m;
  });

const DATE_MESSAGE = 'payoutDate must be a real date written YYYY-MM-DD';

/** A real calendar day, YYYY-MM-DD, as the date at 00:00 UTC; null when it is not one. */
const dayOf = (v: string): Date | null => {
  try {
    parseYmd(v);
    return utcDateOfYmd(v);
  } catch {
    return null;
  }
};

const ymdDay = z.string().trim().transform((v, ctx) => {
  const day = dayOf(v);
  if (!day) ctx.addIssue({ code: 'custom', message: DATE_MESSAGE });
  return day ?? z.NEVER;
});

/** A calendar day (YYYY-MM-DD) or a full ISO timestamp. */
const payoutDate = z.string().trim().transform((v, ctx) => {
  const when = v.length === 10 ? dayOf(v) : /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(v) ? new Date(v) : null;
  if (!when || Number.isNaN(when.getTime())) {
    ctx.addIssue({ code: 'custom', message: DATE_MESSAGE });
    return z.NEVER;
  }
  return when;
});

const reference = z.string().trim().min(1, 'reference is required').max(120);

export const payoutLineSchema = z.object({
  externalOrderRef: z.string().trim().min(1, 'externalOrderRef is required').max(120),
  orderId: z.number().int().positive().optional(),
  expAmount: money('expAmount', { min: 'positive' }),
  charge: money('charge', { min: 'zero' }).optional(),
});

export const partnerPayoutSchema = z.object({
  partnerId: z.number().int().positive(),
  payoutDate,
  payoutAmount: money('payoutAmount', { min: 'positive' }),
  reference,
  currency: z.string().trim().length(3).transform((v) => v.toUpperCase()).optional(),
  notes: z.string().trim().max(500).optional(),
  lines: z.array(payoutLineSchema)
    .min(1, 'Send at least one line')
    .max(MAX_PAYOUT_LINES, `A payout takes at most ${MAX_PAYOUT_LINES} lines; send the rest as a second payout`),
}).superRefine((value, ctx) => {
  const seenOrders = new Set<number>();
  const seenRefs = new Set<string>();
  value.lines.forEach((line, index) => {
    if (line.orderId !== undefined) {
      if (seenOrders.has(line.orderId)) ctx.addIssue({ code: 'custom', path: ['lines', index, 'orderId'], message: `Order ${line.orderId} is listed twice` });
      seenOrders.add(line.orderId);
    }
    const ref = line.externalOrderRef.toLowerCase();
    if (seenRefs.has(ref)) ctx.addIssue({ code: 'custom', path: ['lines', index, 'externalOrderRef'], message: `${line.externalOrderRef} is listed twice` });
    seenRefs.add(ref);
  });
});

export type PartnerPayoutInput = z.infer<typeof partnerPayoutSchema>;

/** Input of the manual payout (F-908): money from a partner with no paid-order list. `payoutDate` is a day, default now. */
const manualPayoutBase = z.object({
  partnerId: z.number().int().positive(),
  amount: money('amount', { min: 'positive' }),
  payoutDate: ymdDay.optional(),
  /** Optional for a manual payout: empty or missing means the service makes a unique one (it is the idempotency key). */
  reference: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), reference.optional()),
  /** What the payment channel (MoMo, bank) took from the transfer. 0 or more, below `amount`. Booked as a "Bank charges" expense. */
  transferFee: money('transferFee', { min: 'zero' }).optional(),
  notes: z.string().trim().max(500).optional(),
  /** A receipt photo or PDF from POST /api/upload (a local upload path or our own storage). Any other link is a 400 (stored XSS guard). */
  receiptUrl: z.string().trim().refine(isUploadedFileUrl, 'receiptUrl must be a file uploaded through the receipt upload (JPEG, PNG, WebP, GIF or PDF)').optional(),
});
export const manualPayoutSchema = manualPayoutBase.superRefine((value, ctx) => {
  if (value.transferFee && value.transferFee.gte(value.amount)) {
    ctx.addIssue({ code: 'custom', path: ['transferFee'], message: 'transferFee must be less than amount' });
  }
});
export type ManualPayoutInput = z.infer<typeof manualPayoutSchema>;

/** Input of the manual payout preview: the same partner and amount, nothing else. */
export const manualPreviewSchema = manualPayoutBase.pick({ partnerId: true, amount: true });
export type ManualPreviewInput = z.infer<typeof manualPreviewSchema>;

/** Input of a line link: the order that takes the line. The line is in the path. */
export const lineLinkSchema = z.object({ orderId: z.number().int().positive().max(2_147_483_647) });

/** Input of the MCP tool `partner_payout_line_link`: the line named by its payout, and the order that takes it. */
export const payoutLineLinkToolSchema = z.object({
  partnerId: z.number().int().positive().max(2_147_483_647),
  reference,
  externalOrderRef: z.string().trim().min(1, 'externalOrderRef is required').max(120),
  orderId: z.number().int().positive().max(2_147_483_647),
});
