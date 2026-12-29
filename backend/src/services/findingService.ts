import { FindingStatus, FindingType, Prisma } from '@prisma/client';
import prisma, { TransactionClient } from '../utils/prisma';
import * as Money from '../utils/money';
import { AppError } from '../middleware/errorHandler';
import { isOwner, Requester } from '../utils/authUtils';
import { resolveTenantId } from '../utils/tenantContext';
import { fullName } from '../utils/nameUtils';
import { OPEN_COLLECTION_STATUSES } from '../utils/collectionCash';
import { auditService } from './auditService';
import { GLAutomationService } from './glAutomationService';
import { notify } from './inbox/inboxService';
import logger from '../utils/logger';
import { ResolveStatus } from '../validators/findingSchema';
import { getStoreTimeZone, localDate, ymdOfUtc } from './kpi/dates';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The "d Mon" label of an instant in the tenant's store zone ("8 Nov"), as the notes of Findings write a day. */
export function storeDayLabel(tenantId: string | null | undefined, instant: Date): string {
  const [, month, day] = localDate(instant, getStoreTimeZone(tenantId)).split('-').map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

type LatestFinding = { id: number; status: FindingStatus; amount: Prisma.Decimal | null; resolvedAt: Date | null; createdAt: Date };

const sameAmount = (a: Prisma.Decimal | null | undefined, b: Prisma.Decimal | Money.MoneyInput | null | undefined): boolean =>
  a == null || b == null ? a == null && b == null : Money.parse(a).eq(Money.parse(b as Money.MoneyInput));

/**
 * The rule for a check that runs again and again over the same subject (the one place for it). `latest` is the newest
 * Finding of the key in any status (null when none).
 *   none               -> create an open Finding
 *   open               -> `update` (the caller refreshes amount / note)
 *   closed, same amount -> `keep`: the owner's decision stands
 *   closed, new amount  -> create a new open Finding whose note says what the amount was when it was closed
 * `systemClosedIsNew`: a Finding the system itself closed when its cause cleared (status `closed`) is not an owner
 * decision, so the same amount appearing again is a new problem and opens a new Finding.
 */
function reopenDecision(
  latest: LatestFinding | null | undefined,
  data: Prisma.FindingUncheckedCreateInput,
  systemClosedIsNew: boolean,
): { action: 'create' | 'update' | 'keep'; data: Prisma.FindingUncheckedCreateInput } {
  if (!latest) return { action: 'create', data };
  if (latest.status === 'open') return { action: 'update', data };
  if (systemClosedIsNew && latest.status === 'closed') return { action: 'create', data };
  if (sameAmount(latest.amount, data.amount as Prisma.Decimal | null | undefined)) return { action: 'keep', data };
  const was = ` Was ${Money.toApi(latest.amount ?? 0)} when closed on ${storeDayLabel(data.tenantId, latest.resolvedAt ?? latest.createdAt)}.`;
  return { action: 'create', data: { ...data, note: ((data.note ?? '') + was).trim() } };
}

/** The tail `reopenDecision` adds to the note of a Finding that comes back. */
const WAS_TAIL = / Was \S+ when closed on \d{1,2} [A-Z][a-z]{2}\.$/;

const latestSelect = { id: true, status: true, amount: true, resolvedAt: true, createdAt: true } as const;

/**
 * Open a Finding unless one for the same (type, subjectType, subjectId) already exists in the current tenant.
 * Default: an open one counts. `includeClosed`: any status counts, so a resolved Finding is not re-created.
 * `reopenOnChange`: for a check that repeats. Reads the latest Finding of the key in any status; a closed one with the
 * same amount stands, one with a different amount opens a new Finding that says what the amount was when it closed
 * (see `reopenDecision`). `systemClosedIsNew` goes with it.
 * `updateAmount`: an existing open Finding gets the new amount. Runs inside the tenant context.
 * `db`: pass a transaction client to write in the caller's transaction (stockService does).
 * Returns the id of the Finding that now stands for the key (the existing one, or the new one).
 */
export async function openFindingOnce(
  data: Prisma.FindingUncheckedCreateInput,
  opts: { includeClosed?: boolean; updateAmount?: boolean; reopenOnChange?: boolean; systemClosedIsNew?: boolean } = {},
  db: Pick<TransactionClient, 'finding'> = prisma,
): Promise<number> {
  const key = { type: data.type, subjectType: data.subjectType, subjectId: data.subjectId };
  if (opts.reopenOnChange) {
    const latest = await db.finding.findFirst({ where: key, orderBy: { id: 'desc' }, select: latestSelect });
    const decision = reopenDecision(latest, data, !!opts.systemClosedIsNew);
    if (decision.action === 'create') return (await db.finding.create({ data: decision.data, select: { id: true } })).id;
    if (decision.action === 'update' && opts.updateAmount && data.amount != null && !sameAmount(latest!.amount, data.amount as Prisma.Decimal)) {
      await db.finding.update({ where: { id: latest!.id }, data: { amount: data.amount } });
    }
    return latest!.id;
  }
  const existing = await db.finding.findFirst({
    where: { ...key, ...(opts.includeClosed ? {} : { status: 'open' }) },
    select: { id: true, status: true, amount: true },
  });
  if (!existing) {
    return (await db.finding.create({ data, select: { id: true } })).id;
  }
  if (opts.updateAmount && existing.status === 'open' && data.amount !== undefined && data.amount !== null
    && !Money.orZero(existing.amount).eq(Money.parse(data.amount as Prisma.Decimal))) {
    await db.finding.update({ where: { id: existing.id }, data: { amount: data.amount } });
  }
  return existing.id;
}

/**
 * `openFindingOnce` with `reopenOnChange` for many keys of one (type, subjectType), one read and at most one createMany
 * (the ledger check opens a Finding per gap day). Same rule. `updateOpen`: an open Finding whose amount or note
 * changed gets the new ones. Returns the number of Findings created.
 */
export async function syncFindings(
  items: Prisma.FindingUncheckedCreateInput[],
  opts: { updateOpen?: boolean; systemClosedIsNew?: boolean } = {},
  db: Pick<TransactionClient, 'finding'> = prisma,
): Promise<number> {
  if (items.length === 0) return 0;
  const where = { OR: [...new Set(items.map((i) => `${i.type}|${i.subjectType}`))].map((k) => {
    const [type, subjectType] = k.split('|');
    return { type: type as FindingType, subjectType, subjectId: { in: items.filter((i) => `${i.type}|${i.subjectType}` === k).map((i) => i.subjectId) } };
  }) };
  const rows = await db.finding.findMany({ where, orderBy: { id: 'desc' }, select: { ...latestSelect, type: true, subjectType: true, subjectId: true, note: true } });
  const keyOf = (f: { type: string; subjectType: string; subjectId: string }) => `${f.type}|${f.subjectType}|${f.subjectId}`;
  const latestOf = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!latestOf.has(keyOf(r))) latestOf.set(keyOf(r), r);

  const toCreate: Prisma.FindingUncheckedCreateInput[] = [];
  const updates: Array<ReturnType<typeof db.finding.update>> = [];
  for (const item of items) {
    const latest = latestOf.get(keyOf(item));
    const decision = reopenDecision(latest, item, !!opts.systemClosedIsNew);
    if (decision.action === 'create') toCreate.push(decision.data);
    else if (decision.action === 'update' && opts.updateOpen) {
      // A refreshed note keeps the "Was ... when closed" tail the Finding was opened with
      const note = item.note ? item.note + (WAS_TAIL.exec(latest!.note ?? '')?.[0] ?? '') : item.note;
      if (!sameAmount(latest!.amount, item.amount as Prisma.Decimal | null | undefined) || (note ?? null) !== latest!.note) {
        updates.push(db.finding.update({ where: { id: latest!.id }, data: { amount: item.amount, note } }));
      }
    }
  }
  await Promise.all([toCreate.length ? db.finding.createMany({ data: toCreate }) : undefined, ...updates]);
  return toCreate.length;
}

/**
 * `openFindingOnce` for many Findings in one go (a settlement opens several): one read for the keys, one createMany for
 * the missing, one read for the new ids. Same rule: a Finding with the key in any status counts, so a resolved one is not
 * re-created. Returns the id for each item, in order.
 */
export async function openFindingsOnce(
  items: Prisma.FindingUncheckedCreateInput[],
  db: Pick<TransactionClient, 'finding'> = prisma,
): Promise<number[]> {
  if (items.length === 0) return [];
  const keyOf = (f: { type: string; subjectType: string; subjectId: string }) => `${f.type}|${f.subjectType}|${f.subjectId}`;
  const groups = new Map<string, { type: Prisma.FindingUncheckedCreateInput['type']; subjectType: string; ids: string[] }>();
  for (const item of items) {
    const g = groups.get(`${item.type}|${item.subjectType}`) ?? { type: item.type, subjectType: item.subjectType, ids: [] };
    g.ids.push(item.subjectId);
    groups.set(`${item.type}|${item.subjectType}`, g);
  }
  const where = { OR: [...groups.values()].map((g) => ({ type: g.type, subjectType: g.subjectType, subjectId: { in: g.ids } })) };
  const read = () => db.finding.findMany({ where, select: { id: true, type: true, subjectType: true, subjectId: true } });

  const have = new Set((await read()).map(keyOf));
  const missing = items.filter((i, at) => !have.has(keyOf(i)) && items.findIndex((j) => keyOf(j) === keyOf(i)) === at);
  if (missing.length > 0) await db.finding.createMany({ data: missing });
  const idOf = new Map((await read()).map((f) => [keyOf(f), f.id]));
  return items.map((i) => idOf.get(keyOf(i))!);
}

// ---- M5-T08: the Findings list and its work (F-909) ----

export interface FindingFilters {
  type?: FindingType;
  status?: FindingStatus;
  /** A user id, or `none` for Findings nobody works on. */
  assigneeId?: number | 'none';
  page: number;
  limit: number;
}

const findingSelect = {
  id: true, type: true, status: true, subjectType: true, subjectId: true, amount: true, note: true,
  explanation: true, assigneeId: true, resolvedById: true, resolvedAt: true, createdAt: true, settlementId: true,
  assignee: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.FindingSelect;

type FindingRow = Prisma.FindingGetPayload<{ select: typeof findingSelect }>;

/** One Finding as the API returns it. */
function findingView(f: FindingRow) {
  const { assignee, ...rest } = f;
  return { ...rest, assignee: assignee ? { id: assignee.id, name: fullName(assignee) } : null };
}

const whereOf = (filters: FindingFilters): Prisma.FindingWhereInput => ({
  ...(filters.type ? { type: filters.type } : {}),
  ...(filters.status ? { status: filters.status } : {}),
  ...(filters.assigneeId === 'none' ? { assigneeId: null } : filters.assigneeId !== undefined ? { assigneeId: filters.assigneeId } : {}),
});
const newestFirst = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.FindingOrderByWithRelationInput[];

/** Findings of the current tenant, newest first, with the type, status and assignee filters. */
export async function listFindings(filters: FindingFilters) {
  const { page, limit } = filters;
  const where = whereOf(filters);
  const [rows, total] = await Promise.all([
    prisma.finding.findMany({ where, select: findingSelect, orderBy: newestFirst, skip: (page - 1) * limit, take: limit }),
    prisma.finding.count({ where }),
  ]);
  return { findings: rows.map(findingView), pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

/**
 * The work list: one item for each payout with its Findings inside, and one item for every Finding that has no payout.
 * Newest first. The filters pick the Findings, and an item holds only those. The page is cut from the items, so a payout
 * is never split over two pages.
 */
export async function listFindingItems(filters: FindingFilters) {
  const { page, limit } = filters;
  const keys = await prisma.finding.findMany({ where: whereOf(filters), select: { id: true, settlementId: true }, orderBy: newestFirst });
  const items = new Map<string, { settlementId: number | null; ids: number[] }>();
  for (const { id, settlementId } of keys) {
    const key = settlementId === null ? `finding:${id}` : `payout:${settlementId}`;
    const item = items.get(key);
    if (item) item.ids.push(id); else items.set(key, { settlementId, ids: [id] });
  }
  const shown = [...items].slice((page - 1) * limit, page * limit);
  const [rows, payouts] = await Promise.all([
    prisma.finding.findMany({ where: { id: { in: shown.flatMap(([, i]) => i.ids) } }, select: findingSelect }),
    prisma.partnerSettlement.findMany({
      where: { id: { in: shown.flatMap(([, i]) => (i.settlementId === null ? [] : [i.settlementId])) } },
      select: { id: true, reference: true, payoutDate: true, unappliedAmount: true, partner: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const payoutOf = new Map(payouts.map((p) => [p.id, p]));
  return {
    items: shown.map(([key, { settlementId, ids }]) => {
      const payout = settlementId === null ? undefined : payoutOf.get(settlementId);
      return {
        key,
        payout: payout
          ? { id: payout.id, reference: payout.reference, partnerName: fullName(payout.partner), payoutDate: ymdOfUtc(payout.payoutDate), heldAmount: Money.toApi(payout.unappliedAmount) }
          : null,
        // Oldest first inside a payout: the order of its list
        findings: [...ids].sort((a, b) => a - b).flatMap((id) => (rowOf.has(id) ? [findingView(rowOf.get(id)!)] : [])),
      };
    }),
    pagination: { page, limit, total: items.size, pages: Math.ceil(items.size / limit) },
  };
}

/** Open work items, counted as `listFindingItems` shows them: a payout is one. */
export async function countOpenFindingItems(): Promise<number> {
  const [single, payouts] = await Promise.all([
    prisma.finding.count({ where: { status: 'open', settlementId: null } }),
    prisma.finding.findMany({ where: { status: 'open', settlementId: { not: null } }, distinct: ['settlementId'], select: { settlementId: true } }),
  ]);
  return single + payouts.length;
}

/**
 * "Accept all" of one payout: the open Findings the person saw become explained, together or not at all. It never writes
 * off and never posts: money that is held stays held, and an accepted line can still be linked to its order.
 */
export async function acceptPayoutFindings(requester: Requester, settlementId: number, input: { findingIds: number[]; explanation: string }) {
  const tenantId = resolveTenantId();
  const ids = [...new Set(input.findingIds)];
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.finding.updateMany({
      where: { id: { in: ids }, settlementId, status: 'open' },
      data: resolveData('explained', input.explanation, requester.id),
    });
    if (count !== ids.length) throw new AppError('The Findings of this payout were changed by someone else. Reload and try again.', 409, 'FINDING_CHANGED');
    await auditService.record({
      tenantId, actorId: requester.id, actorKind: 'person', channel: 'app',
      action: 'update', resource: 'partner_settlement', resourceId: String(settlementId),
      before: { findings: 'open' },
      after: { findings: 'explained', findingIds: ids, explanation: input.explanation },
      tx,
    });
  });
  return { accepted: ids.length };
}

export interface FindingChange {
  /** A user id to work the Finding; null clears it. */
  assigneeId?: number | null;
  /** explained or written_off; both need `explanation`. */
  status?: ResolveStatus;
  explanation?: string;
}

/**
 * Assign and resolve in one PATCH (F-909). Only an open Finding changes. Explained and written off need a note;
 * a write-off is the owner's call and posts through GLAutomationService.createFindingWriteOffEntry, in the same
 * transaction. The status is claimed with a conditional update, so two people resolving at once cannot both win and
 * the write-off posts once.
 */
export async function updateFinding(requester: Requester, id: number, change: FindingChange) {
  const tenantId = resolveTenantId();
  if (change.assigneeId === undefined && change.status === undefined) throw new AppError('Nothing to change', 400, 'NOTHING_TO_CHANGE');
  const explanation = change.explanation?.trim();
  if (change.status && !explanation) throw new AppError('A note is required to explain or write off a Finding', 400, 'NOTE_REQUIRED');
  if (change.status === 'written_off' && !isOwner(requester)) throw new AppError('Only the owner can write off a Finding', 403, 'OWNER_ONLY');

  const [finding, assignee] = await Promise.all([
    prisma.finding.findFirst({ where: { id }, select: findingSelect }),
    change.assigneeId
      ? prisma.user.findFirst({ where: { id: change.assigneeId, isActive: true, kind: { in: ['person', 'company'] } }, select: { id: true, firstName: true, lastName: true } })
      : null,
  ]);
  if (!finding) throw new AppError('Finding not found', 404);
  if (finding.status !== 'open') throw new AppError(`This Finding is already ${finding.status.replace('_', ' ')}`, 409, 'FINDING_CLOSED');
  if (change.assigneeId && !assignee) throw new AppError('Assignee must be an active user of this account', 400, 'INVALID_ASSIGNEE');

  const resolved = change.status ? resolveData(change.status, explanation!, requester.id) : {};
  await prisma.$transaction(async (tx) => {
    const claim = await tx.finding.updateMany({
      where: { id, status: 'open' },
      data: { ...(change.assigneeId !== undefined ? { assigneeId: change.assigneeId } : {}), ...resolved },
    });
    if (claim.count === 0) throw new AppError('This Finding was changed by someone else. Reload and try again.', 409, 'FINDING_CHANGED');
    if (change.status === 'written_off') {
      await GLAutomationService.createFindingWriteOffEntry(tx as unknown as Prisma.TransactionClient, finding, requester.id, explanation!);
    }
    await auditService.record({
      tenantId, actorId: requester.id, actorKind: 'person', channel: 'app',
      action: 'update', resource: 'finding', resourceId: String(id),
      before: { status: finding.status, assigneeId: finding.assigneeId },
      after: { ...change, explanation },
      tx,
    });
  });

  // The new assignee gets an in-app notification (the per-user inbox the app has). Not for a self-assignment, and a failure here never undoes the assignment.
  const shouldNotify = !!change.assigneeId && change.assigneeId !== finding.assigneeId && change.assigneeId !== requester.id;
  if (shouldNotify) {
    try {
      await notify({
        tenantId,
        event: 'finding_assigned',
        recipients: [change.assigneeId!],
        actorId: requester.id,
        title: 'A check was assigned to you',
        message: `A ${finding.type.replace(/_/g, ' ')} check was assigned to you. Open Finance, then Findings.`,
        data: { findingId: id, type: finding.type },
      });
    } catch (error) {
      logger.warn('Finding assigned but the notification failed', { findingId: id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return findingView({
    ...finding,
    ...resolved,
    ...(change.assigneeId !== undefined ? { assigneeId: change.assigneeId, assignee } : {}),
  });
}

/** What closing a Finding writes: its status, the note, and when and by whom (null for the system). The one place for every close. */
export const resolveData = (status: FindingStatus, explanation: string, resolvedById: number | null) =>
  ({ status, explanation, resolvedAt: new Date(), resolvedById });

/**
 * A later payout cleared the cause of short_pay Findings: close each open one of this partner whose settlement has
 * no unpaid cash left on the orders it matched, as explained with "Cleared by settlement <reference>" (F-909).
 * Runs in the settlement's transaction, after its collections are claimed. Returns the ids it closed.
 */
export async function closeClearedShortPays(
  db: Pick<TransactionClient, 'finding' | 'partnerSettlement' | 'agentCollection'>,
  partnerId: number,
  clearedByReference: string,
): Promise<number[]> {
  const settlements = await db.partnerSettlement.findMany({
    where: { partnerId, shortAmount: { gt: 0 } },
    select: { id: true, lines: { where: { orderId: { not: null } }, select: { orderId: true } } },
  });
  if (settlements.length === 0) return [];
  const open = await db.finding.findMany({
    where: { type: 'short_pay', subjectType: 'partner_settlement', status: 'open', subjectId: { in: settlements.map((s) => String(s.id)) } },
    select: { id: true, subjectId: true },
  });
  if (open.length === 0) return [];

  const settlementOf = new Map(settlements.map((s) => [String(s.id), s]));
  const orderIds = open.flatMap((f) => settlementOf.get(f.subjectId)!.lines.map((l) => l.orderId!));
  const stillOpen = new Set((await db.agentCollection.findMany({
    where: { orderId: { in: orderIds }, status: { in: [...OPEN_COLLECTION_STATUSES] } },
    select: { orderId: true },
  })).map((c) => c.orderId));
  const cleared = open.filter((f) => !settlementOf.get(f.subjectId)!.lines.some((l) => stillOpen.has(l.orderId!)));
  if (cleared.length === 0) return [];

  await db.finding.updateMany({
    where: { id: { in: cleared.map((f) => f.id) }, status: 'open' },
    data: resolveData('explained', `Cleared by settlement ${clearedByReference}`, null),
  });
  return cleared.map((f) => f.id);
}
