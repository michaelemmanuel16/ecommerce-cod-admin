import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Paperclip } from 'lucide-react';
import { Button, Input, Modal, Table, useToast, type Column } from '../../components/ui-v2';
import { financialService } from '../../services/financial.service';
import { useReceiptUpload } from '../../components/financial/modals/useReceiptUpload';
import { receiptLimitText, type ExpenseFormRules } from '../../utils/expenseRules';
import { partnerSettlementsService, type ManualPayoutPreview, type ManualPreviewOrder } from '../../services/partner-settlements.service';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { apiErrorMessage } from '../../utils/apiError';
import { currencySymbol, formatCurrency, todayYmd } from '../../utils/format';
import { toCents } from '../../utils/money';
import { formatOrderNumber } from '../../utils/orderNumber';

interface PartnerPayoutModalProps {
  /** The partner who paid. 0 means none is chosen yet (the Finance header, whose `lead` select picks one). */
  partnerId: number;
  partnerName: string;
  /** Replaces the title and the sub-line when the modal is opened from the Finance header. */
  title?: string;
  description?: string;
  /** A field above the form: the "Paid by" select of the Finance header. */
  lead?: ReactNode;
  onClose: () => void;
  /** A payout was saved: the page reloads the data it shows. */
  onRecorded: () => void;
}

const COLUMNS: Column<ManualPreviewOrder>[] = [
  { key: 'order', header: 'Order', render: (o) => formatOrderNumber(o.orderId) },
  { key: 'applied', header: 'Paid now', right: true, render: (o) => formatCurrency(o.applied) },
  { key: 'result', header: 'Result', render: (o) => (o.clearsOrder ? 'Cleared' : 'Part paid') },
];

/**
 * "Record partner payout" (F-908, M5-T37): the amount clears the partner's oldest unpaid orders first; the order list is the server's own plan.
 * The partner is fixed. The Finance header opens it with a `lead` select and changes `partnerId` when one is picked.
 */
export function PartnerPayoutModal({ partnerId, partnerName, title, description, lead, onClose, onRecorded }: PartnerPayoutModalProps) {
  const say = useToast();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayYmd);
  const [reference, setReference] = useState('');
  const [transferFee, setTransferFee] = useState('');
  const [preview, setPreview] = useState<ManualPayoutPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);
  // The receipt photo: the same upload and limits as an expense receipt
  const [rules, setRules] = useState<ExpenseFormRules | null>(null);
  const receipt = useReceiptUpload(rules?.receipt);
  useEffect(() => { financialService.getExpenseCategories().then(setRules).catch(() => setRules(null)); }, []);

  const amountCents = toCents(amount);
  // Keyed on whole cents, so "300", "300." and "300.0" send one request.
  const previewCents = useDebouncedValue(amountCents);

  useEffect(() => {
    const ticket = ++latest.current;
    if (previewCents <= 0 || partnerId <= 0) {
      setPreview(null);
      return;
    }
    partnerSettlementsService.previewManual(partnerId, (previewCents / 100).toFixed(2)).then(
      (plan) => {
        if (ticket !== latest.current) return;
        setPreview(plan);
        setError(null);
      },
      (e) => {
        if (ticket !== latest.current) return;
        setPreview(null);
        setError(apiErrorMessage(e, 'The preview could not load.'));
      },
    );
  }, [partnerId, previewCents]);

  const feeCents = toCents(transferFee);
  const blocked = partnerId <= 0 ? 'Choose who paid' : amountCents <= 0 ? 'Enter an amount above zero' : feeCents < 0 || (transferFee.trim() !== '' && feeCents >= amountCents) ? 'The transfer fee must be 0 or more, and less than the amount' : null;
  const unapplied = preview && preview.unappliedAmount > 0 ? preview.unappliedAmount : null;

  const save = async () => {
    if (blocked || saving || receipt.uploading) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await partnerSettlementsService.recordManual({
        partnerId,
        amount: amount.trim(),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        ...(feeCents > 0 ? { transferFee: (feeCents / 100).toFixed(2) } : {}),
        payoutDate: date,
        ...(receipt.url ? { receiptUrl: receipt.url } : {}),
      });
      const held = saved.unappliedAmount > 0 ? ` ${formatCurrency(saved.unappliedAmount)} is held as unapplied.` : '';
      say(`Payout recorded.${held}`);
      onRecorded();
      onClose();
    } catch (e) {
      setSaving(false);
      setError(apiErrorMessage(e, 'The payout could not be saved.'));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={title ?? `Record partner payout: ${partnerName}`}
      description={description ?? 'Matched to the oldest unpaid orders first.'}
      size="lg"
      footer={
        <>
          <span className="mfnote">Any gap against the order list opens a finding.</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!!blocked || saving || receipt.uploading} onClick={() => void save()}>Record payout</Button>
        </>
      }
    >
      <form className="cform" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {lead}
        <Input label={`Amount (${currencySymbol()})`} type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={amount} autoComplete="off" onChange={(e) => { setAmount(e.target.value); setError(null); }} />
        <Input label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Input label="Reference or receipt number" optional value={reference} autoComplete="off" onChange={(e) => { setReference(e.target.value); setError(null); }} />
        <Input label={`Transfer fee (${currencySymbol()})`} optional type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" hint="What MoMo or the bank took from the transfer. Saved as a Bank charges expense." value={transferFee} autoComplete="off" onChange={(e) => { setTransferFee(e.target.value); setError(null); }} />
        <div className="fl span2">
          <label>Receipt photo <span className="opt">(optional)</span></label>
          <div className="revreceipt sm">
            <div>
              <Paperclip />
              {receipt.url && !receipt.error && <b>{receipt.name ?? 'Receipt attached'}</b>}
              {rules && <small>{receiptLimitText(rules.receipt)}</small>}
              <p>
                <label className="btn file">
                  {receipt.uploading ? 'Uploading...' : receipt.url ? 'Replace photo' : 'Attach photo'}
                  <input type="file" aria-label="Receipt photo" className="sr-only" accept={rules?.receipt.mimeTypes.join(',')}
                    disabled={receipt.uploading} onChange={(e) => { receipt.pick(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
                {receipt.url && !receipt.error && <> <button type="button" className="mini" onClick={receipt.remove}>Remove</button></>}
              </p>
            </div>
          </div>
          {receipt.error && (
            <p role="alert" className="err">
              {receipt.error}{' '}
              {receipt.pending && <button type="button" className="mini" onClick={receipt.retry}>Try again</button>}
            </p>
          )}
        </div>
        <button type="submit" hidden />
      </form>
      <p className="hint">Expected cash is the cash collected minus the partner's fees. The amount you enter is matched to the oldest unpaid orders for this partner, net of their fees.</p>

      {preview && (
        <section className="ppay-plan" aria-label="Orders this payout pays">
          <p className="mut">
            Unpaid now {formatCurrency(preview.unpaidTotal)}. This pays {formatCurrency(preview.appliedAmount)}. Left unpaid {formatCurrency(preview.leftUnpaid)}.
          </p>
          {unapplied !== null && <p role="status" className="ppay-warn" data-testid="unapplied-warning">{formatCurrency(unapplied)} will be held as unapplied</p>}
          {preview.orders.length === 0 ? (
            <p className="mut">{partnerName} has no unpaid orders to clear.</p>
          ) : (
            <Table label="Orders this payout pays" columns={COLUMNS} rows={preview.orders} rowKey={(o) => o.orderId} />
          )}
        </section>
      )}
      {blocked && <p className="mut ppay-gap" data-testid="blocked-reason">{blocked}</p>}
      {error && <p className="err" role="alert">{error}</p>}
    </Modal>
  );
}
