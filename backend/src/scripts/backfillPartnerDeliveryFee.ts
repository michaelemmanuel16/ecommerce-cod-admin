/**
 * One-off fix (delivery fee 0 stamped before the rule existed): a partner's fee rule was entered late, so every order it
 * delivered since the real start date was stamped fee 0 (source `rule`). This moves the delivered rule back to `--from`
 * and stamps the fee on those orders the same way the state machine does: `deliveryFee`, DR 5070 / CR 1015 dated the
 * delivery date (keyed `delivered:<history id>`, so a repeat posts nothing), and the open collection goes down by the fee
 * (`netOpenCollectionByFee`: collection, `totalCollected` and `currentBalance` of the partner's AgentBalance).
 *
 * Only orders with no collection or a still-open one (draft, verified, approved) are written. An order whose collection is
 * already reconciled or deposited is HELD BACK and listed: a deposit settled its gross, so posting the fee would take 1015
 * below what the partner owes. That case needs an owner decision and is not written here.
 * Nothing is deleted. All writes of one run are one transaction. Idempotent: a second --apply changes nothing.
 *
 * Dry run by default (prints the plan, writes nothing).
 * Run: npx ts-node src/scripts/backfillPartnerDeliveryFee.ts --tenant <id> --partner <userId> [--from 2026-10-01] [--apply]
 *      (--allow-production is needed when NODE_ENV=production)
 */
import { CollectionStatus, Prisma } from '@prisma/client';
import prisma from '../utils/prisma';
import { runInTenant } from '../utils/tenantContext';
import { assertNotProduction, hasFlag, option } from '../../scripts/lib/scriptArgs';
import * as Money from '../utils/money';
import { OPEN_COLLECTION_STATUSES } from '../utils/collectionCash';
import { GLAutomationService } from '../services/glAutomationService';
import { findZeroStampedOrders, netOpenCollectionByFee, pickFee, ruleDayOf, PickableRule } from '../services/feeRuleService';
import { getSystemUserId } from '../services/systemUserService';
import { agingCard, cashHeldCheck, ledgerSnapshot } from '../services/collectionsBackfillService';
import { profitByProduct } from '../services/finance/profitService';
import { getStoreTimeZone, monthRange, utcDateOfYmd } from '../services/kpi/dates';

const apply = hasFlag('--apply');
const tenantId = option('--tenant');
const partnerId = Number(option('--partner'));
const from = option('--from') ?? '2026-10-01';
const MONTHS: Array<[number, number]> = [[2026, 10], [2026, 11], [2026, 12]];

interface Row { orderId: number; fee: Money.Money; on: Date; historyId: number | null; collectionStatus: CollectionStatus | null; collectionAmount: Money.Money | null }

/** The delivered rules of the partner as `pickFee` reads them, with the earliest one moved back to `from` when it starts later. */
async function plannedRules(fromDay: Date) {
  const rules = await prisma.feeRule.findMany({ where: { partnerUserId: partnerId, outcome: 'delivered' }, orderBy: { validFrom: 'asc' } });
  if (rules.length === 0) throw new Error(`Partner ${partnerId} has no delivered fee rule: enter one first.`);
  const first = rules[0];
  const move = first.validFrom > fromDay;
  const pickable: PickableRule[] = rules.map((r) => ({ outcome: r.outcome, basis: r.basis, amount: r.amount, validFrom: r === first && move ? fromDay : r.validFrom }));
  return { first, move, pickable };
}

/** Orders to stamp, split into the ones written and the ones held back (collection already settled). */
async function plan(db: Pick<typeof prisma, 'order' | 'orderHistory' | 'agentCollection'>, pickable: PickableRule[], fromDay: Date) {
  const found = await findZeroStampedOrders(db, partnerId, 'delivered', fromDay, null, tenantId);
  const collections = await db.agentCollection.findMany({ where: { orderId: { in: found.map((o) => o.id) } }, select: { orderId: true, status: true, amount: true } });
  const collOf = new Map(collections.map((c) => [c.orderId, c]));
  const write: Row[] = [];
  const heldBack: Row[] = [];
  for (const o of found) {
    const fee = pickFee(pickable, 'delivered', ruleDayOf(o.on, tenantId), o.totalAmount).fee;
    if (fee.lte(0)) continue; // a rule at 0 stamped it correctly
    const c = collOf.get(o.id);
    const row: Row = { orderId: o.id, fee, on: o.on, historyId: o.historyId, collectionStatus: c?.status ?? null, collectionAmount: c ? Money.parse(c.amount) : null };
    if (o.historyId === null) throw new Error(`Order ${o.id} has no delivered history row to key the ledger entry on.`);
    if (c && !OPEN_COLLECTION_STATUSES.includes(c.status)) heldBack.push(row);
    else write.push(row);
  }
  return { write, heldBack };
}

const sumFee = (rows: Row[]) => Money.sum(rows.map((r) => r.fee));
/** What netting takes off the collections: the fee, capped at the collection amount. */
const sumCut = (rows: Row[]) => Money.sum(rows.map((r) => (r.collectionAmount ? Prisma.Decimal.min(r.fee, r.collectionAmount) : Money.ZERO)));
const byStatus = (rows: Row[]) => {
  const out = new Map<string, { n: number; fee: Money.Money }>();
  for (const r of rows) {
    const k = r.collectionStatus ?? 'no collection';
    const cur = out.get(k) ?? { n: 0, fee: Money.ZERO };
    out.set(k, { n: cur.n + 1, fee: cur.fee.plus(r.fee) });
  }
  return [...out].map(([k, v]) => `${k}: ${v.n} orders, ${Money.toApi(v.fee)}`).join('; ') || 'none';
};

/** The numbers an owner checks before and after, as one printable block. */
async function report(label: string) {
  const zone = getStoreTimeZone(tenantId);
  const [card, held, ledger, accounts, balance, ...months] = await Promise.all([
    agingCard(tenantId!),
    cashHeldCheck(tenantId!),
    ledgerSnapshot(tenantId!),
    prisma.$queryRaw<{ code: string; balance: string }[]>`
      SELECT a.code, COALESCE(SUM(t.debit_amount - t.credit_amount), 0)::text AS balance
      FROM accounts a LEFT JOIN account_transactions t ON t.account_id = a.id
      WHERE a.tenant_id = ${tenantId} AND a.code IN ('1015', '5070') GROUP BY a.code`,
    prisma.agentBalance.findFirst({ where: { agentId: partnerId } }),
    ...MONTHS.map(([y, m]) => { const r = monthRange(y, m, zone); return profitByProduct(r.from, r.to); }),
  ]);
  const acct = (code: string) => accounts.find((a) => a.code === code)?.balance ?? '0';
  console.log(`  [${label}] cash with agents ${card.total.amount} (${card.total.orders} orders); overdue ${card.overdue.amount} (${card.overdue.orders} orders)`);
  console.log(`  [${label}] 1015 debit-minus-credit ${Money.toApi(acct('1015'))}; 5070 debit-minus-credit ${Money.toApi(acct('5070'))}`);
  console.log(`  [${label}] AgentBalance partner ${partnerId}: totalCollected ${balance?.totalCollected}, totalDeposited ${balance?.totalDeposited}, currentBalance ${balance?.currentBalance}`);
  MONTHS.forEach(([y, m], i) => console.log(`  [${label}] profit ${y}-${m}: net ${months[i].netProfit}, delivery fees ${months[i].totals.fees}, delivered ${months[i].totals.delivered}`));
  console.log(`  [${label}] ledger Aug/Sep: ${ledger.map((l) => `${l.month} ${l.entries} entries ${l.lines} lines debit ${l.debit} credit ${l.credit} maxId ${l.maxId}`).join('; ')}`);
  const mine = held.find((h) => h.agentId === partnerId);
  if (mine) console.log(`  [${label}] cashHeldCheck partner ${partnerId}: collected ${Money.toApi(mine.collected)}, deposits ${Money.toApi(mine.deposits)}, expected ${Money.toApi(mine.expected)}, held ${Money.toApi(mine.held)}, diff ${Money.toApi(mine.diff)} ${mine.withinLimit ? 'within limit' : 'OUTSIDE LIMIT'}`);
  return JSON.stringify(ledger);
}

async function main() {
  if (!assertNotProduction()) return;
  if (!tenantId || !Number.isInteger(partnerId) || partnerId <= 0) throw new Error('Usage: --tenant <id> --partner <userId> [--from YYYY-MM-DD] [--apply]');
  const fromDay = utcDateOfYmd(from);

  await runInTenant(tenantId, async () => {
    console.log(apply ? 'APPLY' : 'DRY RUN (nothing is written)');
    const { first, move, pickable } = await plannedRules(fromDay);
    const p = await plan(prisma, pickable, fromDay);
    console.log(`tenant ${tenantId}, partner ${partnerId}, fee since ${from}`);
    console.log(`  delivered rule #${first.id}: ${Money.toApi(first.amount)} ${first.basis}, valid from ${first.validFrom.toISOString().slice(0, 10)}${move ? ` -> will move to ${from}` : ' (no move needed)'}`);
    console.log(`  to stamp: ${p.write.length} orders, fees ${Money.toApi(sumFee(p.write))} (${byStatus(p.write)})`);
    console.log(`    1015 falls by ${Money.toApi(sumFee(p.write))}; collections, totalCollected and currentBalance fall by ${Money.toApi(sumCut(p.write))}`);
    console.log(`  HELD BACK (collection already settled, owner decision): ${p.heldBack.length} orders, fees ${Money.toApi(sumFee(p.heldBack))} (${byStatus(p.heldBack)})`);
    if (!apply) return;

    const ledgerBefore = await report('before');
    const userId = await getSystemUserId();
    const stamped = await prisma.$transaction(async (tx) => {
      if (move) await tx.feeRule.update({ where: { id: first.id }, data: { validFrom: fromDay } });
      let n = 0;
      for (const r of p.write) {
        const claim = await tx.order.updateMany({ where: { id: r.orderId, deliveryFee: 0, deliveryFeeSource: 'rule', deletedAt: null }, data: { deliveryFee: r.fee } });
        if (claim.count === 0) continue;
        n += 1;
        await GLAutomationService.createDeliveryFeeEntry(tx as any, { id: r.orderId, tenantId }, 'delivered', r.fee, r.historyId!, userId, r.on);
        const agentId = (await tx.order.findUniqueOrThrow({ where: { id: r.orderId }, select: { deliveryAgentId: true } })).deliveryAgentId!;
        await netOpenCollectionByFee(tx, r.orderId, agentId, r.fee);
      }
      return n;
    }, { timeout: 10 * 60 * 1000, maxWait: 60 * 1000 });
    console.log(`  wrote: ${move ? 'rule moved, ' : ''}${stamped} orders stamped`);
    const ledgerAfter = await report('after');
    const same = ledgerBefore === ledgerAfter;
    console.log(`  Aug/Sep ledger ${same ? 'UNCHANGED' : 'CHANGED'}`);
    if (!same) process.exitCode = 1;
  });
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
