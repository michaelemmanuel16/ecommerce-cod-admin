import { z } from 'zod';
import { defineTool, registerToolDef } from './registry';
import { partnerPayoutSchema } from '../validators/partnerPayoutSchema';
import { previewPartnerPayout, recordPartnerPayout } from '../services/partnerSettlementService';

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
    const p = await previewPartnerPayout(input);
    if (p.partnerMissing) {
      return {
        summary: `Partner ${input.partnerId} is not a delivery partner of this store. Confirming this payout will be refused.`,
        after: { partnerId: input.partnerId, reference: input.reference, partnerMissing: true },
      };
    }
    if (p.alreadyRecorded) {
      return {
        summary: `Payout "${input.reference}" from ${p.partnerName} was recorded before. Recording it again changes nothing.`,
        after: { partnerId: input.partnerId, reference: input.reference, alreadyRecorded: true },
      };
    }
    const held = Number(p.heldAsUnapplied) > 0 ? ` ${p.heldAsUnapplied} ${p.currency} matches no open collection and is held as unapplied.` : '';
    return {
      summary: `Record payout "${input.reference}" from ${p.partnerName}: ${p.payoutAmount} ${p.currency}. ${p.matchedLines.length} of ${input.lines.length} lines match an order (net ${p.matchedNet} ${p.currency}); ${p.unmatchedLines.length} do not (net ${p.unmatchedNet} ${p.currency}). ${p.appliedToCollections} ${p.currency} clears open collections.${held}`,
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
    const p = await previewPartnerPayout(input);
    if (p.partnerMissing) return { partnerId: input.partnerId, reference: input.reference, partnerMissing: true };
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
