import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { FloatingMenu } from '../orders/FloatingMenu';
import type { LogRow } from './types';

interface RetryMenuProps {
  row: LogRow;
  busy: boolean;
  /** Send again to the number on the failed row. */
  onSame: () => void;
  /** Send again to one of the customer's other known numbers. */
  onKnown: (phone: string) => void;
  /** Open the dialog for a new number. */
  onNew: () => void;
}

/**
 * The Retry button of a failed WhatsApp or SMS message: a menu of where to send it again. Same number, the customer's other
 * known numbers, then a new number. It is a FloatingMenu (outside click, Escape, Up and Down).
 */
export function RetryMenu({ row, busy, onSame, onKnown, onNew }: RetryMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <>
      <button
        ref={triggerRef} type="button" className="mini" style={{ marginLeft: 10 }} disabled={busy}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
      >
        {busy ? 'Sending…' : 'Retry'}
        {!busy && <ChevronDown aria-hidden="true" style={{ width: 13, height: 13 }} />}
      </button>
      {open && triggerRef.current && (
        <FloatingMenu anchor={triggerRef.current} label="Send again to" align="left" width={280} onClose={() => setOpen(false)}>
          <button type="button" role="menuitem" onClick={pick(onSame)}>
            Same number{row.recipient ? <span className="pct" style={{ marginLeft: 'auto' }}>{row.recipient}</span> : null}
          </button>
          {(row.knownNumbers ?? []).map((k) => (
            <button key={k.phone} type="button" role="menuitem" onClick={pick(() => onKnown(k.phone))}>
              {k.label}<span className="pct" style={{ marginLeft: 'auto' }}>{k.phone}</span>
            </button>
          ))}
          <hr />
          <button type="button" role="menuitem" onClick={pick(onNew)}>Add a new number…</button>
        </FloatingMenu>
      )}
    </>
  );
}
