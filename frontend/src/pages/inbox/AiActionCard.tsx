import { useState } from 'react';
import { Button } from '../../components/ui-v2';
import type { InboxItem } from '../../services/inbox.service';
import { aiActionOf, describeValue } from './model';

const hasValue = (v: unknown): boolean => describeValue(v) !== '-';

interface Props {
  item: InboxItem;
  /** false when the owner reads everyone's rows (not theirs to decide) or the row is not open: the preview shows, the buttons do not. */
  canDecide: boolean;
  onConfirm: (item: InboxItem) => Promise<void> | void;
  onReject: (item: InboxItem, reason: string) => Promise<void> | void;
}

/**
 * What an AI agent wants to change (M12-T11): the summary, the exact before and after, and Confirm or Reject (with a reason). The agent and
 * the time are on the row above it. A change that stopped being waiting (someone else decided it) answers in the row's toast and leaves the list.
 */
export function AiActionCard({ item, canDecide, onConfirm, onReject }: Props) {
  const action = aiActionOf(item);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (!action) return null;

  const run = async (fn: () => Promise<void> | void) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  return (
    <div className="aiact" data-testid="ai-action">
      <p className="aisum">{action.summary}</p>
      {/* B1 (M12-T15): a side with nothing to show (a create has no "before") is left out, never printed as "-" */}
      {(hasValue(action.before) || hasValue(action.after)) && (
        <dl className="aidiff">
          {hasValue(action.before) && <div><dt>Before</dt><dd>{describeValue(action.before)}</dd></div>}
          {hasValue(action.after) && <div><dt>After</dt><dd>{describeValue(action.after)}</dd></div>}
        </dl>
      )}
      {canDecide && !rejecting && (
        <div className="aibtns">
          <Button size="mini" variant="primary" disabled={busy} onClick={() => void run(() => onConfirm(item))}>Confirm</Button>
          <Button size="mini" disabled={busy} onClick={() => setRejecting(true)}>Reject</Button>
        </div>
      )}
      {canDecide && rejecting && (
        <div className="aireject">
          <label>
            <span className="sr-only">Reason for rejecting</span>
            <input type="text" value={reason} maxLength={500} placeholder="Why? The agent reads this" onChange={(e) => setReason(e.target.value)} />
          </label>
          <Button size="mini" variant="primary" disabled={busy} onClick={() => void run(() => onReject(item, reason.trim()))}>Reject this change</Button>
          <Button size="mini" disabled={busy} onClick={() => { setRejecting(false); setReason(''); }}>Cancel</Button>
        </div>
      )}
    </div>
  );
}
