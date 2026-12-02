import { z } from 'zod';
import { defineTool, registerToolDef } from './registry';
import { moneyFormatter } from './previewText';
import { partnerPayoutSchema } from '../validators/partnerPayoutSchema';
import { previewPartnerPayout, recordPartnerPayout } from '../services/partnerSettlementService';

type PayoutPlan = ReturnType<typeof previewPartnerPayout>;
/** The matcher run for one input object: the gate asks the preview and the stale key for the same input, so they share one run. A confirm parses a new input and runs again. */
const plans = new WeakMap<object, PayoutPlan>();
const planOf = (input: z.infer<typeof partnerPayoutSchema>): PayoutPlan => {
  let plan = plans.get(input);
  if (!plan) plans.set(input, (plan = previewPartnerPayout(input)));
  return plan;
};

registerToolDef(defineTool({
  name: 'partner_payout_record',
  description:
    'Record a payout from a delivery partner (any 3PL company or agent) with its paid-order list. Matches each line to an order, ' +
    'reconciles the matched collections, posts one deposit for the payout, trues up each order\'s delivery fee from the line charge ' +
    'and opens a Finding for every gap. Idempotent: the same partnerId and reference again returns the first result. ' +
    'Input: partnerId, payoutDate (YYYY-MM-DD), payoutAmount (the lump sum received: cash collected minus charges), reference ' +
    '(the partner\'s payment reference), optional currency (must be the store currency) and notes, and lines (1 to 500): ' +
    '{ externalOrderRef, orderId?, expAmount (cash collected on the order), charge? (the fee the partner kept, 0 or more) }. ' +
    'Lines match by orderId, else by the order number in externalOrderRef, else by customer phone and expAmount. Money is a number or a decimal string.',
  input: partnerPayoutSchema as z.ZodType<z.infer<typeof partnerPayoutSchema>>,
  kind: 'write',
  money: true,
  // M12-T07: the matcher runs once with no write: which lines match an order, which do not, and the amounts.
  preview: async (input) => {
    const p = await planOf(input);
    if (p.alreadyRecorded) {
      return {
        summary: `Payout "${input.reference}" from ${p.partnerName} was recorded before. Recording it again changes nothing.`,
        after: { partnerId: input.partnerId, reference: input.reference, alreadyRecorded: true },
      };
    }
    const fmt = await moneyFormatter();
    const held = Number(p.heldAsUnapplied) > 0 ? ` ${fmt(p.heldAsUnapplied)} matches no open collection and is held as unapplied.` : '';
    return {
      summary: `Record payout "${input.reference}" from ${p.partnerName}: ${fmt(p.payoutAmount)}. ${p.matchedLines.length} of ${input.lines.length} lines match an order (net ${fmt(p.matchedNet)}); ${p.unmatchedLines.length} do not (net ${fmt(p.unmatchedNet)}). ${fmt(p.appliedToCollections)} clears open collections.${held}`,
      before: { matchedOrdersOpenCash: p.matchedOrdersOpenCash },
      after: {
        partnerId: input.partnerId, reference: input.reference, payoutAmount: p.payoutAmount,
        matchedLines: p.matchedLines, unmatchedLines: p.unmatchedLines,
        matchedNet: p.matchedNet, unmatchedNet: p.unmatchedNet, appliedToCollections: p.appliedToCollections, heldAsUnapplied: p.heldAsUnapplied,
      },
    };
  },
  // The payout's target (the partner and reference), whether it was recorded since, and which orders its lines match now: a line that
  // matched an open order and no longer does (the order was settled meanwhile) makes the proposal stale.
  staleKey: async (input) => {
    const p = await planOf(input);
    return {
      partnerId: input.partnerId, reference: input.reference, recorded: p.alreadyRecorded,
      matchedOrderIds: p.alreadyRecorded ? [] : p.matchedLines.map((l) => l.orderId).sort((a, b) => a - b),
      unmatched: p.alreadyRecorded ? 0 : p.unmatchedLines.length,
    };
  },
  handler: async (input, ctx, trace) => {
    const settlement = await recordPartnerPayout({ id: ctx.actorId }, input);
    trace.resourceId = String(settlement.id);
    trace.after = { status: settlement.status, replayed: settlement.replayed, payoutAmount: settlement.payoutAmount };
    return settlement;
  },
}));
