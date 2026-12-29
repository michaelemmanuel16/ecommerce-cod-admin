/**
 * Link a saved payout line to its order, so the money held for it pays that order.
 *
 * A payout line that matched no order when the payout was saved leaves its money in 2040 with an open "unmatched_line" Finding.
 * Often the order was only not Delivered yet. The link does for that one line what saving the payout does for a matched line:
 * the same match rule (`refusalFor`), the same fee true-up, the same cover claim and reconcile, the same Findings and the same
 * status rule (`settlementOutcome`). The one new posting moves the money out of 2040 (DR 2040 / CR 1015), because the
 * deposit entry put it there. Nothing here changes how a payout is saved.
 *
 * `planLink` works everything out with no write. The preview returns it; the link runs it again under locks and writes it.
 */
import { AuditChannel, Prisma } from '@prisma/client';
import prisma, { TransactionClient } from '../utils/prisma';
import { AppError } from '../middleware/errorHandler';
import appEvents, { AppEvent } from '../utils/appEvents';
import { TRANSACTION_CONFIG } from '../config/transactionConfig';
import { GL_ACCOUNTS } from '../config/glAccounts';
import { resolveTenantId } from '../utils/tenantContext';
import { getCurrency } from '../utils/currency';
import { loadOrdersByRefs } from '../utils/orderLookup';
import { formatOrderNumber, parseOrderNumber } from '../utils/orderNumber';
import { OPEN_COLLECTION_STATUSES, outstandingOf } from '../utils/collectionCash';
import { fullName } from '../utils/nameUtils';
import * as Money from '../utils/money';
import { ymdOfUtc } from './kpi/dates';
import agentReconciliationService, { planCover } from './agentReconciliationService';
import { GLAutomationService } from './glAutomationService';
import { closeClearedShortPays, openFindingsOnce, resolveData, syncFindings } from './findingService';
import { auditService } from './auditService';
import { isChargeVariance, matchLine, refusalFor, settlementOutcome } from './settlementMatching';
import {
  applyTrueUps, candidateOf, chargeVarianceFinding, findExisting, FindingRef, loadMatchIndex, overPayFinding, partnerName, SettlementPayload,
  settlementView, shortPayFinding,
} from './partnerSettlementService';

type Db = TransactionClient | typeof prisma;

/** `auditChannel` is set by the API route; a registry tool leaves it out because `runTool` writes the audit row. */
export interface LinkActor { id: number; auditChannel?: AuditChannel }

async function loadLine(db: Db, lineId: number) {
  const line = await (db as TransactionClient).partnerSettlementLine.findFirst({
    where: { id: lineId },
    include: {
      settlement: {
        include: {
          lines: { orderBy: { id: 'asc' } },
          deposit: { select: { id: true, status: true, allocations: true, notes: true } },
          partner: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  if (!line) throw new AppError('Payout line not found', 404, 'LINE_NOT_FOUND');
  return line;
}
type LoadedLine = Awaited<ReturnType<typeof loadLine>>;

const excessFindingOf = (db: Db, depositId: number) => (db as TransactionClient).finding.findFirst({
  where: { type: 'excess_deposit', subjectType: 'agent_deposit', subjectId: String(depositId) },
  orderBy: { id: 'desc' },
  select: { id: true, status: true, note: true },
});

/** Why no order can be linked to this line now, or null. The order's own reasons come from `refusalFor`. */
async function lineRefusal(db: Db, line: LoadedLine): Promise<{ message: string; code: string } | null> {
  if (line.matched) {
    return { message: line.orderId === null ? 'This line is already matched' : `This line is already matched to order ${formatOrderNumber(line.orderId)}`, code: 'LINE_ALREADY_MATCHED' };
  }
  const { deposit } = line.settlement;
  if (deposit?.status !== 'verified') return { message: 'The deposit of this payout is not verified, so it holds no money for an order', code: 'DEPOSIT_NOT_VERIFIED' };
  // A write-off took the money out of 2040 (DR 2040 / CR 5100). It is not held any more, so it cannot pay an order.
  if ((await excessFindingOf(db, deposit.id))?.status === 'written_off') {
    return { message: 'The held money of this payout was written off, so it cannot pay an order', code: 'HELD_MONEY_WRITTEN_OFF' };
  }
  return null;
}

/** What the payout's fee true-ups added to the fees booked so far (5070 debits less credits), so the review rule can compare the whole payout as at save time. */
async function trueUpSoFar(db: Db, settlementId: number): Promise<Money.Money> {
  const entries = await (db as TransactionClient).journalEntry.findMany({
    where: {
      sourceType: 'delivery_fee', isVoided: false,
      OR: [{ externalRef: `trueup:${settlementId}` }, { externalRef: { startsWith: `trueup:${settlementId}:` } }],
    },
    select: { transactions: { where: { account: { code: GL_ACCOUNTS.DELIVERY_FEES } }, select: { debitAmount: true, creditAmount: true } } },
  });
  return Money.sum(entries.flatMap((e) => e.transactions.map((t) => Money.sub(t.debitAmount, t.creditAmount))));
}

/** Everything one link changes, worked out with no write. Throws the reason when the line or the order cannot be linked. */
async function planLink(db: Db, line: LoadedLine, orderId: number) {
  const s = line.settlement;
  const blocked = await lineRefusal(db, line);
  if (blocked) throw new AppError(blocked.message, 409, blocked.code);

  const [found] = await loadOrdersByRefs(db, { ids: [orderId], externalIds: [], phones: [] }, { phoneStatuses: ['delivered'] });
  if (!found) throw new AppError(`Order ${formatOrderNumber(orderId)} was not found`, 404, 'ORDER_NOT_FOUND');
  const order = candidateOf(found);
  const matchedLines = s.lines.filter((l) => l.matched);
  const taken = new Set(matchedLines.flatMap((l) => (l.orderId === null ? [] : [l.orderId])));
  const expAmount = Money.parse(line.expAmount);
  const charge = Money.parse(line.charge);
  const refuse = (reason: string) => new AppError(`Order ${formatOrderNumber(orderId)} cannot take this line. ${reason}.`, 409, 'ORDER_NOT_LINKABLE');
  const refusal = refusalFor(order, { externalOrderRef: line.externalOrderRef, expAmount, charge }, s.partnerId, taken);
  if (refusal) throw refuse(refusal);

  // The fee true-up: the collection holds cash net of the fee, so it moves by the difference
  const booked = order.deliveryFee ?? Money.ZERO;
  const diff = charge.minus(booked);
  const [open] = await agentReconciliationService.loadOpenCollections(db, s.partnerId, [orderId]);
  if (!open) throw refuse('Its cash is booked to another delivery partner');
  const cash = { ...open, amount: Money.sub(open.amount, diff) };
  const owed = outstandingOf(cash);

  // The held money pays the order: never more than the line brought, than is still held, or than the order owes
  const net = expAmount.minus(charge);
  const held = Money.parse(s.unappliedAmount);
  const cover = planCover([{ ...cash }], Prisma.Decimal.max(Prisma.Decimal.min(net, held), Money.ZERO));
  const heldAfter = held.minus(cover.matched);
  const orderLeft = owed.minus(cover.matched);

  // The payout, worked out again as if the line had matched when it was saved
  const due = Prisma.Decimal.max(net.minus(Money.orZero(open.allocatedAmount)), Money.ZERO);
  const expectedNet = Money.add(s.expectedNet, due);
  const unmatchedLines = s.lines.length - matchedLines.length - 1;
  const outcome = settlementOutcome({ unmatchedLines, payout: s.payoutAmount, expectedNet });
  const chargedBefore = Money.sum(matchedLines.map((l) => Money.parse(l.charge)));
  const bookedBefore = chargedBefore.minus(await trueUpSoFar(db, s.id));
  const needsReview = isChargeVariance(bookedBefore.plus(booked), chargedBefore.plus(charge));

  return {
    line, settlement: s, order, collection: open, booked, charge, diff, expAmount, net, cover, held, heldAfter, orderLeft,
    expectedNet, unmatchedLines, outcome, needsReview, variance: isChargeVariance(booked, charge),
  };
}
type LinkPlan = Awaited<ReturnType<typeof planLink>>;

const summaryOf = (p: LinkPlan) => ({
  lineId: p.line.id,
  settlementId: p.settlement.id,
  reference: p.settlement.reference,
  partnerName: partnerName(p.settlement.partner),
  externalOrderRef: p.line.externalOrderRef,
  orderId: p.order.id,
  orderAmount: Money.toApi(p.order.gross),
  expAmount: Money.toApi(p.expAmount),
  feeBooked: Money.toApi(p.booked),
  charge: Money.toApi(p.charge),
  chargeVariance: p.variance,
  appliedToOrder: Money.toApi(p.cover.matched),
  orderLeftUnpaid: Money.toApi(p.orderLeft),
  heldBefore: Money.toApi(p.held),
  heldAfter: Money.toApi(p.heldAfter),
  statusBefore: p.settlement.status,
  statusAfter: p.outcome.status,
  shortAmount: Money.toApi(p.outcome.shortAmount),
  unmatchedLinesLeft: p.unmatchedLines,
});

/** What linking the line to the order would do, with no write. Throws the refusal the link would throw. */
export async function previewLineLink(lineId: number, orderId: number) {
  const [plan, currency] = await Promise.all([loadLine(prisma, lineId).then((line) => planLink(prisma, line, orderId)), getCurrency()]);
  const order = await prisma.order.findFirst({ where: { id: orderId }, select: { customer: { select: { firstName: true, lastName: true } } } });
  return { currency, customerName: fullName(order?.customer) || null, ...summaryOf(plan) };
}

/** The line as the link window shows it, with the order the matcher finds for it now (or the order the payout list named). */
export async function getLineToLink(lineId: number) {
  const line = await loadLine(prisma, lineId);
  const s = line.settlement;
  const blocked = await lineRefusal(prisma, line);
  let suggestedOrderId: number | null = null;
  if (!blocked) {
    // The list may have named the order by id. It is kept in the payload, not on the line.
    const input = (s.payload as unknown as { input?: { lines?: Array<{ externalOrderRef?: string; orderId?: number }> } } | null)?.input;
    const named = input?.lines?.find((l) => l.externalOrderRef === line.externalOrderRef)?.orderId;
    const wanted = { externalOrderRef: line.externalOrderRef, orderId: named, expAmount: Money.parse(line.expAmount), charge: Money.parse(line.charge) };
    const index = await loadMatchIndex(prisma as unknown as TransactionClient, s.partnerId, [wanted]);
    const taken = new Set(s.lines.flatMap((l) => (l.matched && l.orderId !== null ? [l.orderId] : [])));
    const inList = named ?? parseOrderNumber(line.externalOrderRef);
    suggestedOrderId = matchLine(wanted, s.partnerId, index, taken).order?.id ?? (inList !== null && index.byId.has(inList) ? inList : null);
  }
  return {
    lineId: line.id,
    externalOrderRef: line.externalOrderRef,
    expAmount: Money.toApi(line.expAmount),
    charge: Money.toApi(line.charge),
    net: Money.toApi(Money.sub(line.expAmount, line.charge)),
    note: line.note,
    partnerName: partnerName(s.partner),
    reference: s.reference,
    payoutDate: ymdOfUtc(s.payoutDate),
    heldAmount: Money.toApi(s.unappliedAmount),
    blockedReason: blocked?.message ?? null,
    suggestedOrderId,
  };
}

/** The id of a line named the way an outside agent knows it: partner, payout reference and the partner's own order reference. */
export async function findPayoutLine(partnerId: number, reference: string, externalOrderRef: string): Promise<number> {
  const s = await findExisting(partnerId, reference);
  if (!s) throw new AppError(`No payout with reference "${reference}" is recorded for this partner`, 404, 'PAYOUT_NOT_FOUND');
  // A payout list holds a reference once, whatever the letter case (partnerPayoutSchema)
  const line = s.lines.find((l) => l.externalOrderRef.toLowerCase() === externalOrderRef.toLowerCase());
  if (!line) throw new AppError(`Payout "${reference}" has no line "${externalOrderRef}"`, 404, 'LINE_NOT_FOUND');
  return line.id;
}

/** The Findings of the payout after a link: the held money, the line, and the gaps `settlementOutcome` found. Returns the Findings the link opened. */
async function updateFindings(tx: TransactionClient, p: LinkPlan, actorId: number): Promise<FindingRef[]> {
  const { settlement: s, line, order, outcome } = p;
  const number = formatOrderNumber(order.id);
  const lineFindings = await tx.finding.findMany({
    where: { type: 'unmatched_line', subjectType: 'settlement_line', subjectId: String(line.id), status: { not: 'closed' } },
    select: { id: true, explanation: true },
  });
  for (const f of lineFindings) {
    // A note someone wrote before stays readable after the new one
    const note = `Linked to order ${number}.${f.explanation ? ` Earlier note: ${f.explanation}` : ''}`;
    await tx.finding.update({ where: { id: f.id }, data: resolveData('closed', note, actorId) });
  }

  const excess = await excessFindingOf(tx, s.depositId!);
  if (excess && p.cover.matched.gt(0)) {
    await tx.finding.update({
      where: { id: excess.id },
      data: {
        amount: p.heldAfter,
        note: `${excess.note ?? ''} ${Money.toApi(p.cover.matched)} of it was linked to order ${number}.`.trim(),
        ...(p.heldAfter.isZero() && excess.status === 'open' ? resolveData('closed', `All of the held money is linked to orders. The last one is ${number}.`, actorId) : {}),
      },
    });
  }

  const opened = p.variance ? [chargeVarianceFinding(s, { lineId: line.id, orderId: order.id, booked: p.booked, charge: p.charge })] : [];
  const refs: FindingRef[] = (await openFindingsOnce(opened, tx)).map((id, i) => ({ id, type: opened[i].type }));

  // The payout's own gaps. As at save time, money still held is reported by excess_deposit and not again as over_pay.
  const gaps = [
    ...(outcome.shortAmount.gt(0) ? [shortPayFinding(s, s.payoutAmount, p.expectedNet, outcome.shortAmount)] : []),
    ...(outcome.overAmount.gt(0) && p.heldAfter.isZero() ? [overPayFinding(s, s.payoutAmount, p.expectedNet, outcome.overAmount)] : []),
  ];
  const ofPayout = { subjectType: 'partner_settlement', subjectId: String(s.id), status: 'open' as const };
  if (!gaps.some((g) => g.type === 'over_pay')) {
    await tx.finding.updateMany({ where: { ...ofPayout, type: 'over_pay' }, data: resolveData('closed', `Line linked to order ${number}: the payout is not above the list any more.`, actorId) });
  }
  await syncFindings(gaps, { updateOpen: true }, tx);
  if (gaps.length > 0) {
    refs.push(...(await tx.finding.findMany({ where: { ...ofPayout, type: { in: gaps.map((g) => g.type) } }, select: { id: true, type: true } })));
  }
  return refs;
}

async function applyLink(tx: TransactionClient, actor: LinkActor, lineId: number, orderId: number) {
  const tenantId = resolveTenantId();
  // Locks first, in the order the other money paths take them (payout, deposit, partner balance, collections), then read
  const first = await loadLine(tx, lineId);
  await tx.$queryRaw`SELECT id FROM partner_settlements WHERE id = ${first.settlementId} AND tenant_id = ${tenantId} FOR UPDATE`;
  if (first.settlement.depositId !== null) await tx.$queryRaw`SELECT id FROM agent_deposits WHERE id = ${first.settlement.depositId} AND tenant_id = ${tenantId} FOR UPDATE`;
  const balance = await agentReconciliationService.getOrCreateBalance(first.settlement.partnerId, tx) as { id: number };
  await tx.$queryRaw`SELECT id FROM agent_balances WHERE id = ${balance.id} FOR UPDATE`;

  // Read again after the locks: another link may have changed the line since the first read
  const p = await planLink(tx, await loadLine(tx, lineId), orderId);
  const { settlement: s, line, order, cover } = p;
  const deposit = s.deposit!;
  const changed = () => new AppError('This payout was changed by someone else. Reload and try again.', 409, 'PAYOUT_CHANGED');

  const claim = await tx.partnerSettlementLine.updateMany({
    where: { id: line.id, matched: false },
    data: { matched: true, orderId: order.id, matchedBy: 'linked', note: null, outcome: 'delivered' },
  });
  if (claim.count !== 1) throw changed();

  // 1. The real charge replaces the fee booked at delivery
  if (!p.diff.isZero()) {
    await applyTrueUps(tx, [{ collection: order.collection!, orderId: order.id, charge: p.charge, diff: p.diff }]);
    await GLAutomationService.createFeeTrueUpEntry(tx as unknown as Prisma.TransactionClient, s, p.diff, actor.id, new Date(), line.id);
  }

  // 2. The held money covers the collection and leaves 2040; a collection paid in full is reconciled
  const { byCollection } = await agentReconciliationService.claimCovers(tx, cover.covers);
  if (byCollection.size !== cover.covers.length) throw changed();
  await GLAutomationService.createHeldMoneyAppliedEntry(tx as unknown as Prisma.TransactionClient, {
    lineId: line.id, orderId: order.id, reference: s.reference, depositId: deposit.id, tenantId, amount: cover.matched, userId: actor.id,
  });
  if (p.orderLeft.lte(0)) {
    await agentReconciliationService.reconcileCollectionRows(
      tx, [{ collectionId: p.collection.id, orderId: order.id, settlementLineId: line.id }], actor.id,
      cover.covers.length > 0 ? {} : { onlyFrom: OPEN_COLLECTION_STATUSES },
    );
  }
  if (cover.matched.gt(0)) {
    // Rejecting the deposit undoes its allocations, so the linked order must be one of them
    const allocations = Array.isArray(deposit.allocations) ? deposit.allocations : [];
    await tx.agentDeposit.update({
      where: { id: deposit.id },
      data: {
        allocations: [...allocations, ...cover.allocations] as unknown as Prisma.InputJsonValue,
        notes: `${deposit.notes ?? ''} (${Money.toApi(cover.matched)} linked to order ${formatOrderNumber(order.id)})`.trim(),
      },
    });
  }
  await tx.agentBalance.update({
    where: { id: balance.id },
    data: {
      totalCollected: { decrement: p.diff },
      totalDeposited: { increment: cover.matched },
      currentBalance: { decrement: p.diff.plus(cover.matched) },
    },
  });

  // 3. Findings and the status of the payout
  await closeClearedShortPays(tx, s.partnerId, s.reference);
  const opened = await updateFindings(tx, p, actor.id);
  const payload = (s.payload ?? { findings: [] }) as unknown as SettlementPayload;
  const known = new Set((payload.findings ?? []).map((f) => f.id));
  const findings = [...(payload.findings ?? []), ...opened.filter((f) => !known.has(f.id))].sort((a, b) => a.id - b.id);
  const updated = await tx.partnerSettlement.update({
    where: { id: s.id },
    data: {
      expectedNet: p.expectedNet, shortAmount: p.outcome.shortAmount, unappliedAmount: p.heldAfter, status: p.outcome.status, needsReview: p.needsReview,
      payload: { ...payload, findings } as unknown as Prisma.InputJsonValue,
    },
    include: { lines: { orderBy: { id: 'asc' } } },
  });
  return { link: summaryOf(p), settlement: settlementView(updated) };
}

/** Link the line to the order in one transaction. A line or an order that is already matched is refused (409), also when two people link at once. */
export async function linkPayoutLine(actor: LinkActor, lineId: number, orderId: number) {
  const result = await prisma.$transaction((tx) => applyLink(tx, actor, lineId, orderId), TRANSACTION_CONFIG);
  appEvents.emit(AppEvent.AGENT_COLLECTION_RECONCILED);
  if (actor.auditChannel) {
    const { link } = result;
    await auditService.record({
      actorId: actor.id, actorKind: 'person', channel: actor.auditChannel,
      action: 'update', resource: 'partner_settlement', resourceId: String(link.settlementId),
      input: { lineId, orderId },
      before: { status: link.statusBefore, unappliedAmount: link.heldBefore },
      after: { status: link.statusAfter, unappliedAmount: link.heldAfter, linkedOrderId: orderId, appliedToOrder: link.appliedToOrder },
    });
  }
  return result;
}

/** What a proposed link depends on: any difference at confirm time makes the proposal stale. */
export async function lineLinkState(lineId: number, orderId: number) {
  const line = await loadLine(prisma, lineId);
  const [order] = await loadOrdersByRefs(prisma, { ids: [orderId], externalIds: [], phones: [] }, { phoneStatuses: ['delivered'] });
  const c = order?.agentCollection;
  return {
    lineId, orderId, matched: line.matched, held: Money.toApi(line.settlement.unappliedAmount), payoutStatus: line.settlement.status,
    depositStatus: line.settlement.deposit?.status ?? null, orderStatus: order?.status ?? null, partnerId: order?.deliveryAgentId ?? null,
    fee: order?.deliveryFee ? Money.toApi(order.deliveryFee) : null,
    collection: c ? { status: c.status, amount: Money.toApi(c.amount), allocated: Money.toApi(c.allocatedAmount) } : null,
  };
}
