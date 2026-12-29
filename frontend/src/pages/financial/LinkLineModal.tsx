import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, EmptyState, Input, Modal, useToast } from '../../components/ui-v2';
import { ListSkeleton } from '../deliveries/ListSkeleton';
import { refreshBlocks } from './profit/useBlock';
import { partnerSettlementsService, type LineLinkPreview, type PayoutLine } from '../../services/partner-settlements.service';
import type { SettlementStatus } from '../../services/finance-overview.service';
import { useShellStore } from '../../stores/shellStore';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { apiErrorMessage } from '../../utils/apiError';
import { formatCurrency } from '../../utils/format';
import { formatOrderNumber } from '../../utils/orderNumber';
import { dayLabel } from './findingsModel';

const PAYOUT_STATUS: Record<SettlementStatus, string> = { matched: 'Matched', short: 'Short', over: 'Over', unmatched: 'Lines to check' };

/** "1042" or "#1042" as an order id; null for anything else. */
const orderIdOf = (text: string): number | null => {
  const m = /^#?\s*(\d{1,9})$/.exec(text.trim());
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
};

const change = (before: string, after: string) => (before === after ? <b>{after}</b> : <>{before} to <b>{after}</b></>);

/** What the link changes, from the server's own plan. */
function Plan({ plan }: { plan: LineLinkPreview }) {
  return (
    <section className="ppay-plan" aria-label="What the link changes">
      <p className="fmeta">
        <Link className="linkbtn" to={`/orders/${plan.orderId}`} target="_blank" rel="noreferrer">{formatOrderNumber(plan.orderId)}</Link>
        {plan.customerName && <> · {plan.customerName}</>} · order amount <b className="num">{formatCurrency(plan.orderAmount)}</b>
      </p>
      {plan.orderAmount !== plan.expAmount && (
        <p role="status" className="ppay-warn">The partner collected {formatCurrency(plan.expAmount)}, but the order amount is {formatCurrency(plan.orderAmount)}. Check that this is the right order.</p>
      )}
      <ul className="fmeta linkplan">
        <li>Paid to the order: <b className="num">{formatCurrency(plan.appliedToOrder)}</b></li>
        {plan.orderLeftUnpaid > 0 && <li>Still unpaid on the order: <b className="num">{formatCurrency(plan.orderLeftUnpaid)}</b></li>}
        <li>Delivery fee: <span className="num">{change(formatCurrency(plan.feeBooked), formatCurrency(plan.charge))}</span></li>
        <li>Held money of this payout: <span className="num">{change(formatCurrency(plan.heldBefore), formatCurrency(plan.heldAfter))}</span></li>
        <li>Payout: {change(PAYOUT_STATUS[plan.statusBefore], PAYOUT_STATUS[plan.statusAfter])}{plan.unmatchedLinesLeft > 0 && `, ${plan.unmatchedLinesLeft} ${plan.unmatchedLinesLeft === 1 ? 'line' : 'lines'} left`}</li>
      </ul>
    </section>
  );
}

/** Link a payout line that matched no order to its order: the money held for the line pays the order. The plan shown is the server's own. */
export function LinkLineModal({ lineId, onClose, onLinked }: { lineId: number; onClose: () => void; onLinked: () => void }) {
  const say = useToast();
  const [line, setLine] = useState<PayoutLine | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [number, setNumber] = useState('');
  const [plan, setPlan] = useState<LineLinkPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);

  const load = () => {
    setLoadError(null);
    partnerSettlementsService.line(lineId).then(
      (l) => { setLine(l); if (l.suggestedOrderId !== null) setNumber(String(l.suggestedOrderId)); },
      (e) => setLoadError(apiErrorMessage(e, 'The payout line could not load.')),
    );
  };
  useEffect(load, [lineId]);

  const orderId = orderIdOf(number);
  const askFor = useDebouncedValue(orderId);
  const blocked = line?.blockedReason ?? null;

  useEffect(() => {
    const ticket = ++latest.current;
    setPlan(null);
    if (askFor === null || !line || blocked) return;
    partnerSettlementsService.previewLink(lineId, askFor).then(
      (p) => { if (ticket === latest.current) { setPlan(p); setError(null); } },
      (e) => { if (ticket === latest.current) setError(apiErrorMessage(e, 'The preview could not load.')); },
    );
  }, [askFor, line, blocked, lineId]);

  // The plan on screen must be for the number in the field
  const ready = plan !== null && plan.orderId === orderId;

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await partnerSettlementsService.linkLine(lineId, plan.orderId);
      void useShellStore.getState().fetchCounts(); // the Finance pill counts open Findings
      refreshBlocks();
      say(`Line linked to order ${formatOrderNumber(plan.orderId)}. ${formatCurrency(plan.appliedToOrder)} paid to it.`);
      onLinked();
      onClose();
    } catch (e) {
      setSaving(false);
      setError(apiErrorMessage(e, 'The line could not be linked.'));
    }
  };

  let body;
  if (loadError) body = <EmptyState title={loadError} action={<Button onClick={load}>Try again</Button>} />;
  else if (!line) body = <ListSkeleton label="Loading the payout line" rows={2} height={44} />;
  else {
    body = (
      <form className="fform" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="fmeta">
          Line <b>{line.externalOrderRef}</b> of payout <b>{line.reference}</b> from {line.partnerName}, {dayLabel(line.payoutDate)}. Collected <b className="num">{formatCurrency(line.expAmount)}</b>, partner charge <b className="num">{formatCurrency(line.charge)}</b>.
        </p>
        {line.note && <p className="fmeta">When the payout was saved: {line.note}.</p>}
        {blocked
          ? <p className="err" role="alert">{blocked}.</p>
          : <Input label="Order number" inputMode="numeric" autoComplete="off" placeholder="1042" value={number} hint="The order must be Delivered, with this partner, and not paid yet."
              error={number.trim() !== '' && orderId === null ? 'Enter the order number, for example 1042.' : undefined}
              onChange={(e) => { setNumber(e.target.value); setError(null); }} />}
        {ready && <Plan plan={plan} />}
        {error && <p className="err" role="alert">{error}</p>}
        <button type="submit" hidden />
      </form>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Link payout line to an order"
      description="The money held for this line pays the order."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ready || saving} onClick={() => void save()}>Link to order</Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
