import { z } from 'zod';
import { defineTool, registerToolDef } from './registry';
import { AppError } from '../middleware/errorHandler';
import { isUniqueViolation } from '../utils/prismaErrors';
import * as Money from '../utils/money';
import agentReconciliationService from '../services/agentReconciliationService';
import { loadPartner } from '../services/deliveryPartnerAdminService';
import { outstandingOf } from '../utils/collectionCash';
import { fullName } from '../utils/nameUtils';
import { moneyFormatter } from './previewText';
import { idField } from './shared';

/**
 * M12-T08: cash-held write tools. They call the reconciliation service the app calls (verify a collection, create and verify a
 * partner deposit), so the partner's cash held, the order's payment status and the ledger move as for a person. Both lock on
 * "Needs confirm" (money). Permission cell: payouts:create, the cell of partner_payout_record, the other tool that posts a deposit.
 */

const nameOf = (u: { firstName: string; lastName: string } | null | undefined) => fullName(u) || 'the partner';
const heldOf = async (partnerId: number) => Money.orZero((await agentReconciliationService.getAgentBalance(partnerId))?.currentBalance);

// ---- collection_verify ----

/** The collection as `verifyCollection` accepts it: the same refusals, in the same words. */
async function loadVerifiable(collectionId: number) {
  const c = await agentReconciliationService.getCollection(collectionId);
  if (!c) throw new AppError('Collection record not found', 404);
  if (c.status === 'reconciled') throw new AppError('Already verified', 409, 'ALREADY_VERIFIED');
  if (c.status !== 'draft') throw new AppError(`Collection cannot be reconciled from status: ${c.status}`, 400);
  return c;
}

registerToolDef(defineTool({
  name: 'collection_verify',
  description: 'Verify the cash collected by a delivery partner on one delivered order (a draft collection): the collection becomes reconciled, the order\'s payment status becomes reconciled, and the partner\'s cash held goes down by what no deposit has covered yet. Posts no ledger entry: the cash moves to the bank when a deposit is verified. Input: collectionId. Refused when the collection is already verified or when it is more than the partner\'s cash held.',
  input: z.object({ collectionId: idField }),
  kind: 'write',
  money: true,
  preview: async (input) => {
    const c = await loadVerifiable(input.collectionId);
    const outstanding = outstandingOf(c);
    const held = await heldOf(c.agentId);
    if (held.lt(outstanding)) throw new AppError('Verification failed: the collection amount exceeds the partner cash held', 400);
    const fmt = await moneyFormatter();
    return {
      summary: `Verify collection ${c.id} (order ${c.orderId}) from ${nameOf(c.agent)}: ${fmt(Money.toApi(outstanding))}. Their cash held goes from ${fmt(Money.toApi(held))} to ${fmt(Money.toApi(held.minus(outstanding)))}. The order's payment status becomes reconciled. No ledger entry: the cash moves when a deposit is verified.`,
      before: { status: c.status, cashHeld: Money.toApi(held) },
      after: { status: 'reconciled', cashHeld: Money.toApi(held.minus(outstanding)), amount: Money.toApi(outstanding), partnerId: c.agentId, orderId: c.orderId },
    };
  },
  staleKey: async (input) => {
    const c = await agentReconciliationService.getCollection(input.collectionId);
    if (!c) throw new AppError('Collection record not found', 404);
    return { status: c.status, amount: Money.toApi(c.amount), allocatedAmount: Money.toApi(Money.orZero(c.allocatedAmount)) };
  },
  handler: async (input, ctx, trace) => {
    const c = await loadVerifiable(input.collectionId);
    const heldBefore = await heldOf(c.agentId);
    trace.resourceId = String(c.id);
    trace.before = { status: c.status, cashHeld: Money.toApi(heldBefore) };
    // The service claims the row (draft only) and debits the cash held in one transaction: a second verify gets "Already verified".
    await agentReconciliationService.verifyCollection(c.id, ctx.actorId);
    const heldAfter = await heldOf(c.agentId);
    trace.after = { status: 'reconciled', cashHeld: Money.toApi(heldAfter), amount: Money.toApi(outstandingOf(c)) };
    return {
      verified: true,
      collectionId: c.id,
      orderId: c.orderId,
      partnerId: c.agentId,
      amount: Money.toApi(c.amount),
      status: 'reconciled',
      cashHeldBefore: Money.toApi(heldBefore),
      cashHeldAfter: Money.toApi(heldAfter),
    };
  },
}));

// ---- deposit_create ----

const DEPOSIT_METHODS = ['bank_transfer', 'cash', 'mobile_money', 'check'] as const;

const depositInput = z.object({
  partnerId: idField,
  amount: z.union([z.number().min(0.1).max(999999999.99), z.string().trim().regex(/^(?!0+(\.0+)?$)\d+(\.\d+)?$/, 'amount must be a number above 0')]),
  depositMethod: z.enum(DEPOSIT_METHODS),
  referenceNumber: z.string().trim().min(1).max(100),
  notes: z.string().trim().max(500).optional(),
});

/** The deposit already recorded under this reference, if it is this same one; another partner's or another amount is a conflict (409). */
async function recordedDeposit(input: z.infer<typeof depositInput>) {
  const found = await agentReconciliationService.getDepositByReference(input.referenceNumber);
  if (!found) return null;
  if (found.agentId !== input.partnerId || Money.compare(found.amount, input.amount) !== 0) {
    throw new AppError('A deposit with this reference number already exists', 409);
  }
  return found;
}

registerToolDef(defineTool({
  name: 'deposit_create',
  description: 'Record cash a delivery partner paid in (a deposit) and verify it at once: the partner\'s cash held goes down by the amount, the amount clears their oldest open collections first, and one ledger entry is posted. Input: partnerId (the delivery partner), amount (not above their cash held), depositMethod (bank_transfer, cash, mobile_money or check), referenceNumber (unique), optional notes. Idempotent: the same referenceNumber, partner and amount again returns the first deposit and posts nothing.',
  input: depositInput,
  kind: 'write',
  money: true,
  preview: async (input) => {
    const [partner, existing] = await Promise.all([loadPartner(input.partnerId), recordedDeposit(input)]);
    const name = nameOf(partner);
    if (existing) {
      return {
        summary: `Deposit "${input.referenceNumber}" from ${name} is already recorded (${existing.status}). Nothing will change.`,
        after: { depositId: existing.id, status: existing.status },
      };
    }
    const p = await agentReconciliationService.previewDeposit(input.partnerId, input.amount);
    const fmt = await moneyFormatter();
    const amount = Money.parse(input.amount);
    const excess = p.excess.gt(0) ? ` ${fmt(Money.toApi(p.excess))} is more than their open collections: it is kept as an excess deposit and a Finding is opened.` : '';
    return {
      summary: `Record and verify a ${input.depositMethod.replace(/_/g, ' ')} deposit of ${fmt(Money.toApi(amount))} from ${name} (ref ${input.referenceNumber}). Their cash held goes from ${fmt(Money.toApi(p.cashHeld))} to ${fmt(Money.toApi(p.cashHeld.minus(amount)))}. It clears ${p.collectionsCleared} open collection${p.collectionsCleared === 1 ? '' : 's'}. One ledger entry is posted.${excess}`,
      before: { cashHeld: Money.toApi(p.cashHeld) },
      after: {
        partnerId: input.partnerId, amount: Money.toApi(amount), referenceNumber: input.referenceNumber, status: 'verified',
        cashHeld: Money.toApi(p.cashHeld.minus(amount)), coversOpenCollections: Money.toApi(p.covered), excess: Money.toApi(p.excess),
      },
    };
  },
  // A create-type tool compares its target: the partner and the reference, and whether the reference is used.
  staleKey: async (input) => ({
    partnerId: input.partnerId, referenceNumber: input.referenceNumber,
    recorded: (await agentReconciliationService.getDepositByReference(input.referenceNumber)) !== null,
  }),
  handler: async (input, ctx, trace) => {
    const existing = await recordedDeposit(input);
    const heldBefore = await heldOf(input.partnerId);
    if (existing) {
      trace.resourceId = String(existing.id);
      trace.before = { cashHeld: Money.toApi(heldBefore) };
      trace.after = { depositId: existing.id, status: existing.status, replayed: true };
      return { created: false, depositId: existing.id, status: existing.status, message: `Deposit "${input.referenceNumber}" is already recorded; no change made.` };
    }
    await loadPartner(input.partnerId);

    let deposit;
    try {
      deposit = await agentReconciliationService.createDeposit(input.partnerId, input.amount, input.depositMethod, input.referenceNumber, input.notes);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('A deposit with this reference number already exists', 409);
      throw err;
    }
    trace.resourceId = String(deposit.id);
    trace.before = { cashHeld: Money.toApi(heldBefore) };
    try {
      // Claims the pending row, debits the cash held and posts the entry in one transaction: the ledger posts once.
      await agentReconciliationService.verifyDeposit(deposit.id, ctx.actorId);
    } catch (err) {
      // Nothing posted. Close the pending row so it does not wait for a person, and show the reason.
      await agentReconciliationService.rejectDeposit(deposit.id, ctx.actorId, `Not verified: ${err instanceof Error ? err.message : 'verification failed'}`).catch(() => undefined);
      throw err;
    }
    const heldAfter = await heldOf(input.partnerId);
    trace.after = { depositId: deposit.id, status: 'verified', amount: Money.toApi(deposit.amount), cashHeld: Money.toApi(heldAfter) };
    return {
      created: true,
      depositId: deposit.id,
      partnerId: input.partnerId,
      amount: Money.toApi(deposit.amount),
      status: 'verified',
      cashHeldBefore: Money.toApi(heldBefore),
      cashHeldAfter: Money.toApi(heldAfter),
    };
  },
}));
