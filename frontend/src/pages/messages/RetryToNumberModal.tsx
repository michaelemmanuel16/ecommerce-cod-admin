import { useState } from 'react';
import { Button, Input, Modal } from '../../components/ui-v2';
import type { LogRow } from './types';

/** Same shape the API accepts: digits with an optional leading +, 9 to 15 digits. Spaces, dashes and brackets are dropped first. */
const clean = (v: string) => v.replace(/[\s\-()]/g, '');
const PLAUSIBLE = /^\+?\d{9,15}$/;

/** "Add a new number" of the Retry menu: one typed number. The caller sends and says how it went. */
export function RetryToNumberModal({ row, busy, onSend, onClose }: {
  row: LogRow;
  busy: boolean;
  onSend: (to: string, saveAsAlternate?: boolean) => void;
  onClose: () => void;
}) {
  const [phone, setPhone] = useState('');
  const [save, setSave] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Only a customer who has no alternative phone yet: it is never overwritten
  const canSave = !!row.customer && !!row.canSaveAlternate;

  const send = () => {
    const to = clean(phone);
    if (!PLAUSIBLE.test(to)) { setError('Enter a phone number with 9 to 15 digits, for example 233241110000'); return; }
    setError(null);
    onSend(to, canSave ? save : undefined);
  };

  return (
    <Modal
      open onClose={onClose} title="Send to a new number" description="The same message goes to this number. The customer's main phone does not change."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !phone.trim()} onClick={send}>{busy ? 'Sending…' : 'Send'}</Button></>}
    >
      <div className="fld">
        <Input
          label="Phone number" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !busy && phone.trim()) send(); }}
          hint={row.recipient ? `The number that failed: ${row.recipient}` : undefined} error={error ?? undefined}
        />
      </div>
      {canSave && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
          Save as this customer's alternative phone
        </label>
      )}
    </Modal>
  );
}
