import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ShieldCheck } from 'lucide-react';
import { refreshBlocks, useBlock } from './profit/useBlock';
import { useV2Page } from '../../components/shell/useV2Page';
import { useShellStore } from '../../stores/shellStore';
import { Button, ConfirmDialog, EmptyState, Modal, Pagination, Select, Table, Tag, useToast, type Column } from '../../components/ui-v2';
import { GuardedButtonV2 } from '../../components/financial/GuardedButtonV2';
import { ListSkeleton } from '../deliveries/ListSkeleton';
import {
  FINDING_TYPES, findingAssignees, findingsService, type Assignee, type Finding, type FindingFilters, type FindingItem, type FindingStatus, type FindingType, type LedgerGapLine,
} from '../../services/findings.service';
import { LinkLineModal } from './LinkLineModal';
import { apiErrorMessage } from '../../utils/apiError';
import { formatCurrency, formatDate } from '../../utils/format';
import { dayLabel, feeScreenOf, findingTitle, ledgerGapExplanation, payoutTitle, STATUS_LABEL, STATUS_TONE, TYPE_LABEL } from './findingsModel';

const PAGE_SIZE = 25;
const STATUSES: FindingStatus[] = ['open', 'explained', 'closed', 'written_off'];

/** After a save every cached list is old, whatever its filters. */
const reload = () => refreshBlocks(['findings:{']);

/** What is wrong with one ledger gap day: how many orders differ, and the first reasons in plain words. Shown in the Resolve window. */
function GapSummary({ finding }: { finding: Finding }) {
  const detail = useBlock(`finding-detail:${finding.id}`, () => findingsService.detail(finding.id));
  const lines = detail.data?.lines ?? [];
  if (detail.status === 'failed' && !detail.data) return <p className="fmeta">The detail for {dayLabel(finding.subjectId)} could not load.</p>;
  if (!detail.data) return <p className="fmeta" role="status">Loading the orders for {dayLabel(finding.subjectId)}.</p>;
  if (lines.length === 0) return <p className="fmeta">{dayLabel(finding.subjectId)}: no order-level difference found.</p>;
  return (
    <div className="fmeta">
      <p><b>{dayLabel(finding.subjectId)}</b>: {lines.length === 1 ? '1 order differs.' : `${lines.length} orders differ.`}</p>
      <ul>
        {lines.slice(0, 3).map((l) => <li key={l.orderId ?? l.reason.text}>{l.orderRef ? `${l.orderRef}: ` : ''}{l.reason.text}</li>)}
      </ul>
      {lines.length > 3 && <p>and {lines.length - 3} more.</p>}
    </div>
  );
}

const money = (n: number) => formatCurrency(n);

/** The orders behind one ledger gap day: totals, then each order where the orders and the books differ, with the reason. */
function GapDetailModal({ finding, onClose }: { finding: Finding; onClose: () => void }) {
  const detail = useBlock(`finding-detail:${finding.id}`, () => findingsService.detail(finding.id));
  const data = detail.data;
  const columns: Column<LedgerGapLine>[] = [
    {
      key: 'order',
      header: 'Order',
      render: (l) => (l.orderId !== null ? <Link className="linkbtn" to={`/orders/${l.orderId}`}>{l.orderRef}</Link> : <span className="mut">No order</span>),
    },
    { key: 'orders', header: 'In orders', right: true, render: (l) => <span className="num">{money(l.orderAmount)}</span> },
    { key: 'books', header: 'In books', right: true, render: (l) => <span className="num">{money(l.ledgerAmount)}</span> },
    { key: 'delivered', header: 'Delivered', render: (l) => (l.deliveryDate ? dayLabel(l.deliveryDate) : <span className="mut">—</span>) },
    { key: 'booked', header: 'Booked on', render: (l) => (l.ledgerEntryDates.length > 0 ? l.ledgerEntryDates.map(dayLabel).join(', ') : <span className="mut">Not booked</span>) },
    { key: 'why', header: 'Why', render: (l) => <span className="fnote">{l.reason.text}</span> },
  ];

  let body;
  if (!data && detail.status === 'failed') body = <EmptyState title="The detail could not load." action={<Button onClick={detail.retry}>Try again</Button>} />;
  else if (!data) body = <ListSkeleton label="Loading the orders" rows={3} height={44} />;
  else {
    body = (
      <div className="fform">
        <p className="fmeta">
          Orders <b className="num">{money(data.orderRevenue)}</b> · Books <b className="num">{money(data.ledgerRevenue)}</b> · Gap <b className="num">{money(data.gap)}</b>
        </p>
        {data.lines.length > 0
          ? <Table label="Orders that differ" columns={columns} rows={data.lines} rowKey={(l) => l.orderId ?? l.reason.text} />
          : <EmptyState title="No order-level difference found" text="The gap may be rounding or a ledger entry with no order." />}
      </div>
    );
  }
  return (
    <Modal open onClose={onClose} size="xl" title={findingTitle(finding)} description={ledgerGapExplanation(finding.amount) ?? undefined} footer={<Button onClick={onClose}>Close</Button>}>
      {body}
    </Modal>
  );
}

/** Resolve one Finding: give it to someone, explain it, or (owner only) write it off. A note is required to explain or write off. */
function ResolveModal({ finding, people, onClose, onDone }: { finding: Finding; people: Assignee[]; onClose: () => void; onDone: () => void }) {
  const say = useToast();
  const [assignee, setAssignee] = useState(finding.assigneeId ? String(finding.assigneeId) : '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const needsNote = note.trim() === '';

  const save = async (change: Parameters<typeof findingsService.update>[1], done: string) => {
    setBusy(true);
    setError(null);
    try {
      await findingsService.update(finding.id, change);
      void useShellStore.getState().fetchCounts(); // the Finance pill counts open Findings
      say(done);
      onDone();
      onClose();
    } catch (e) {
      setBusy(false);
      setConfirmOff(false);
      setError(apiErrorMessage(e, 'The Finding could not be saved.'));
    }
  };
  const assignChange = assignee === '' ? null : Number(assignee);
  const assignmentChanged = assignChange !== finding.assigneeId;

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={findingTitle(finding)}
        description={finding.note ?? undefined}
        footer={
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button disabled={busy || !assignmentChanged} onClick={() => void save({ assigneeId: assignChange }, assignChange === null ? 'Finding unassigned' : 'Finding assigned')}>Save assignment</Button>
            <GuardedButtonV2 perm="resolveFinding" variant="primary" disabled={busy || needsNote} onClick={() => void save({ status: 'explained', explanation: note.trim(), ...(assignmentChanged ? { assigneeId: assignChange } : {}) }, 'Finding explained')}>Mark explained</GuardedButtonV2>
            <GuardedButtonV2 perm="writeOffFinding" variant="danger" disabled={busy || needsNote} onClick={() => setConfirmOff(true)}>Write off</GuardedButtonV2>
          </>
        }
      >
        <div className="fform">
          {finding.type === 'ledger_gap' && <GapSummary finding={finding} />}
          {finding.amount !== null && <p className="fmeta">Amount <b className="num">{formatCurrency(finding.amount)}</b></p>}
          <Select label="Assigned to" value={assignee} onChange={(e) => setAssignee(e.target.value)} hint={people.length === 0 ? 'Only the owner, admins and managers can pick a person.' : undefined} disabled={people.length === 0}>
            <option value="">Nobody</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <div className="fl">
            <label htmlFor="finding-note">Note</label>
            <textarea id="finding-note" value={note} onChange={(e) => setNote(e.target.value)} />
            <p className="hint">Required to explain or write off.</p>
          </div>
          {error && <p className="err" role="alert">{error}</p>}
        </div>
      </Modal>
      <ConfirmDialog
        open={confirmOff}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => void save({ status: 'written_off', explanation: note.trim(), ...(assignmentChanged ? { assigneeId: assignChange } : {}) }, 'Finding written off')}
        action="Write off"
        count={1}
        noun="Finding"
        title="Write off this Finding?"
      >
        {finding.amount !== null ? `${formatCurrency(finding.amount)} is posted to the ledger as a loss or a payable cleared.` : 'This posts to the ledger.'} You cannot undo it.
      </ConfirmDialog>
    </>
  );
}

type PayoutItem = FindingItem & { payout: NonNullable<FindingItem['payout']> };
/** A table row: the payout itself, or one Finding (inside an open payout, or on its own). */
type Row = { kind: 'payout'; item: PayoutItem; open: boolean } | { kind: 'finding'; finding: Finding; inside: boolean };

const isPayout = (item: FindingItem): item is PayoutItem => item.payout !== null;
const openOf = (item: FindingItem) => item.findings.filter((f) => f.status === 'open');

const rowsOf = (items: FindingItem[], opened: ReadonlySet<string>): Row[] =>
  items.flatMap((item): Row[] => {
    const inside = isPayout(item);
    const findings = item.findings.map((finding): Row => ({ kind: 'finding', finding, inside }));
    if (!isPayout(item)) return findings;
    const open = opened.has(item.key);
    return [{ kind: 'payout', item, open }, ...(open ? findings : [])];
  });

/** Accept every open Finding of one payout with one note. It explains them; it never writes off money. */
function AcceptAllModal({ item, onClose, onDone }: { item: PayoutItem; onClose: () => void; onDone: () => void }) {
  const say = useToast();
  const [note, setNote] = useState('Checked. Accepted as the partner reported it.');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = openOf(item);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await findingsService.acceptPayout(item.payout.id, open.map((f) => f.id), note.trim());
      void useShellStore.getState().fetchCounts(); // the Finance pill counts open items
      say('Payout accepted');
      onDone();
      onClose();
    } catch (e) {
      setBusy(false);
      setError(apiErrorMessage(e, 'The payout could not be accepted.'));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Accept all for this payout?"
      description={payoutTitle(item)}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || note.trim() === ''} onClick={() => void save()}>Accept all</Button>
        </>
      }
    >
      <div className="fform">
        <ul className="fmeta linkplan">
          {open.map((f) => <li key={f.id}><b>{TYPE_LABEL[f.type]}</b>{f.amount !== null && <> · <span className="num">{formatCurrency(f.amount)}</span></>}</li>)}
        </ul>
        <p className="fmeta">
          These are marked explained. No money is written off.
          {item.payout.heldAmount > 0 && ` ${formatCurrency(item.payout.heldAmount)} stays held for ${item.payout.partnerName}, and you can still link a line to its order.`}
        </p>
        <div className="fl">
          <label htmlFor="accept-note">Note</label>
          <textarea id="accept-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error && <p className="err" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

/** The filters in the URL: status is open unless the link says otherwise or "all"; an unknown type or assignee is ignored. */
function parseFilters(search: URLSearchParams) {
  const type = (FINDING_TYPES as readonly string[]).includes(search.get('type') ?? '') ? (search.get('type') as FindingType) : undefined;
  const statusParam = search.get('status');
  const status: FindingStatus | undefined = statusParam === 'all' ? undefined : STATUSES.includes(statusParam as FindingStatus) ? (statusParam as FindingStatus) : 'open';
  const assigneeParam = search.get('assignee');
  const assigneeId = assigneeParam === 'none' ? ('none' as const) : Number(assigneeParam) > 0 ? Number(assigneeParam) : undefined;
  const page = Math.max(1, Number(search.get('page')) || 1);
  const filters: FindingFilters = { type, status, assigneeId, page, limit: PAGE_SIZE };
  return { filters, statusValue: statusParam === 'all' ? 'all' : status ?? 'open', assigneeValue: assigneeParam ?? '', filtered: Boolean(type || assigneeId !== undefined || status !== 'open') };
}

/** /finance/findings: list, filter, assign, explain and write off Findings (F-909, M5-T35). The filters and page are in the URL. */
export function Findings() {
  useV2Page();
  const [search, setSearch] = useSearchParams();
  const { filters, statusValue, assigneeValue, filtered } = parseFilters(search);
  const { type, status, assigneeId, page } = filters;
  const list = useBlock(`findings:${JSON.stringify(filters)}`, () => findingsService.list(filters));
  const people: Assignee[] = useBlock('findings:assignees', findingAssignees).data ?? [];
  const [resolving, setResolving] = useState<Finding | null>(null);
  const [viewing, setViewing] = useState<Finding | null>(null);
  const [linking, setLinking] = useState<Finding | null>(null);
  const [accepting, setAccepting] = useState<PayoutItem | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpened((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const data = list.data;

  const set = (key: string, value: string) =>
    setSearch((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value); else next.delete(key);
      next.delete('page');
      return next;
    });

  const columns = useMemo<Column<Row>[]>(() => [
    {
      key: 'finding',
      header: 'Finding',
      render: (r) => {
        if (r.kind === 'payout') {
          const { item, open } = r;
          return (
            <div className="fnote">
              <button type="button" className="linkbtn payrow" aria-expanded={open} onClick={() => toggle(item.key)}>
                <ChevronDown className={open ? 'flip' : undefined} />{payoutTitle(item)}
              </button>
              <small>Payout {item.payout.reference}</small>
            </div>
          );
        }
        const f = r.finding;
        return (
          <div className="fnote">
            {f.type === 'ledger_gap'
              ? <button type="button" className="linkbtn" aria-label={`See the orders behind ${findingTitle(f)}`} onClick={() => setViewing(f)}>{findingTitle(f)}</button>
              : <b>{TYPE_LABEL[f.type]}</b>}
            {f.type === 'ledger_gap' && ledgerGapExplanation(f.amount) && <small>{ledgerGapExplanation(f.amount)}</small>}
            {f.note && <small>{f.note}</small>}
            {f.explanation && <small>Note: {f.explanation}</small>}
          </div>
        );
      },
    },
    {
      key: 'amount',
      header: 'Amount',
      right: true,
      render: (r) => {
        if (r.kind === 'payout') return r.item.payout.heldAmount > 0 ? <><b className="num">{formatCurrency(r.item.payout.heldAmount)}</b><small>held</small></> : <span className="mut">—</span>;
        return r.finding.amount === null ? <span className="mut">—</span> : <b className="num">{formatCurrency(r.finding.amount)}</b>;
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => {
        const status = r.kind === 'finding' ? r.finding.status : openOf(r.item).length > 0 ? 'open' : r.item.findings[0].status;
        return <Tag tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Tag>;
      },
    },
    { key: 'who', header: 'Assigned to', render: (r) => (r.kind === 'payout' ? null : r.finding.assignee?.name ?? <span className="mut">Nobody</span>) },
    { key: 'opened', header: 'Opened', render: (r) => formatDate(r.kind === 'payout' ? r.item.findings[0].createdAt : r.finding.createdAt, 'd MMM') },
    {
      key: 'act',
      header: 'Action',
      right: true,
      render: (r) => {
        if (r.kind === 'payout') {
          return openOf(r.item).length > 0
            ? <div className="findacts"><GuardedButtonV2 perm="resolveFinding" size="mini" variant="primary" aria-label={`Accept all: ${payoutTitle(r.item)}`} onClick={() => setAccepting(r.item)}>Accept all</GuardedButtonV2></div>
            : null;
        }
        const f = r.finding;
        const feeScreen = feeScreenOf(f);
        return (
          <div className="findacts">
            {feeScreen && f.status === 'open' && <Link className="mini" to={feeScreen}>Set the fees</Link>}
            {/* A closed one is linked already. One that was only explained still holds the partner's money, so it can be linked. */}
            {f.type === 'unmatched_line' && f.status !== 'closed' && <GuardedButtonV2 perm="linkPayoutLine" size="mini" variant={f.status === 'open' ? 'primary' : undefined} onClick={() => setLinking(f)}>Link to order</GuardedButtonV2>}
            {f.status === 'open' && <Button size="mini" variant={f.type === 'unmatched_line' ? undefined : 'primary'} aria-label={`Resolve ${findingTitle(f)}`} onClick={() => setResolving(f)}>Resolve</Button>}
          </div>
        );
      },
    },
  ], []);

  let body;
  if (!data && list.status === 'failed') body = <EmptyState title="The Findings could not load." action={<Button onClick={list.retry}>Try again</Button>} />;
  else if (!data) body = <ListSkeleton label="Loading Findings" rows={3} height={44} />;
  else if (data.items.length > 0) {
    body = (
      <Table
        label="Findings"
        columns={columns}
        rows={rowsOf(data.items, opened)}
        rowKey={(r) => (r.kind === 'payout' ? r.item.key : r.finding.id)}
        rowClass={(r) => (r.kind === 'finding' && r.inside ? 'inpay' : undefined)}
      />
    );
  }
  else if (filtered) body = <EmptyState title="No Findings match" text="Change the filters to see more." action={<Button onClick={() => setSearch(new URLSearchParams())}>Clear filters</Button>} />;
  else body = <EmptyState icon={<ShieldCheck />} title="No open Findings" text="A gap shows here when a payout, count or deposit does not match the books." />;

  return (
    <section className="findings vstack">
      <div className="head">
        <div>
          <h1>Findings</h1>
          <p>Gaps between the books and what happened. A partner payout is one item, with its lines inside.</p>
        </div>
        <Link className="btn" to="/finance"><ArrowLeft />Finance</Link>
      </div>

      <div className="card findwrap">
        <div className="filters">
          <Select compact label="Status" value={statusValue} onChange={(e) => set('status', e.target.value === 'open' ? '' : e.target.value)}>
            <option value="open">Open</option>
            <option value="explained">Explained</option>
            <option value="closed">Closed</option>
            <option value="written_off">Written off</option>
            <option value="all">All statuses</option>
          </Select>
          <Select compact label="Type" value={type ?? ''} onChange={(e) => set('type', e.target.value)}>
            <option value="">All types</option>
            {FINDING_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </Select>
          <Select compact label="Assigned to" value={assigneeValue} onChange={(e) => set('assignee', e.target.value)}>
            <option value="">Anyone</option>
            <option value="none">Nobody</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>

        {body}

        {data && data.pagination.total > 0 && (
          <Pagination page={page ?? 1} pageSize={PAGE_SIZE} total={data.pagination.total} noun="items" onPageChange={(p) => setSearch((prev) => { const n = new URLSearchParams(prev); n.set('page', String(p)); return n; })} />
        )}
      </div>

      {viewing && <GapDetailModal finding={viewing} onClose={() => setViewing(null)} />}
      {linking && <LinkLineModal lineId={Number(linking.subjectId)} onClose={() => setLinking(null)} onLinked={reload} />}
      {accepting && <AcceptAllModal item={accepting} onClose={() => setAccepting(null)} onDone={reload} />}
      {resolving && <ResolveModal finding={resolving} people={people} onClose={() => setResolving(null)} onDone={reload} />}
    </section>
  );
}
