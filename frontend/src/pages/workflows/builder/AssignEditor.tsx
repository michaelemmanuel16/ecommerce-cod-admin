import clsx from 'clsx';
import { X } from 'lucide-react';
import { Select } from '../../../components/ui-v2';
import type { Option } from '../../orders/useFilterOptions';
import { balanceWeights, equalShares } from '../model';

interface AssignEditorProps {
  config: Record<string, any>;
  onChange: (config: Record<string, any>) => void;
  reps: Option[];
  agents: Option[];
  nameOf: (id: number) => string;
}

/**
 * "Assign to": a role, the people in it, and how to split orders between them, evenly or by weight (M9-T23, F-511).
 * `config = { role, userIds, split, weights }`. A partner is a delivery agent user, so one list serves both.
 */
export function AssignEditor({ config, onChange, reps, agents, nameOf }: AssignEditorProps) {
  const isRep = config.role === 'sales_rep';
  const ids: number[] = config.userIds ?? [];
  const weights: Record<string, number> = config.weights ?? {};
  const pool = (isRep ? reps : agents).filter((p) => !ids.includes(p.id));
  const weighted = config.split === 'weighted';

  const setRole = (role: 'sales_rep' | 'delivery_agent') => {
    if ((role === 'sales_rep') === isRep) return;
    onChange({ ...config, role, userIds: [], weights: {} });
  };
  // Weights are percentages that add up to 100. A change in the list starts everyone at an equal share again.
  const add = (id: number) => { const next = [...ids, id]; onChange({ ...config, userIds: next, weights: equalShares(next) }); };
  const remove = (id: number) => { const next = ids.filter((x) => x !== id); onChange({ ...config, userIds: next, weights: next.length ? equalShares(next) : {} }); };
  const setWeight = (id: number, value: string) => onChange({ ...config, weights: balanceWeights(ids, weights, id, value === '' ? 0 : Number(value)) });

  return (
    <>
      <div className="row2" style={{ marginBottom: 14 }}>
        <div>
          <span className="lbl">Assign to role</span>
          <div className="seg" role="group" aria-label="Assign to role">
            <button type="button" className={clsx(isRep && 'on')} aria-pressed={isRep} onClick={() => setRole('sales_rep')}>Call rep</button>
            <button type="button" className={clsx(!isRep && 'on')} aria-pressed={!isRep} onClick={() => setRole('delivery_agent')}>Delivery agent</button>
          </div>
        </div>
        <div>
          <span className="lbl">How to share orders</span>
          <div className="seg" role="group" aria-label="How to share orders">
            <button type="button" className={clsx(!weighted && 'on')} aria-pressed={!weighted} onClick={() => onChange({ ...config, split: 'even' })}>Evenly</button>
            <button type="button" className={clsx(weighted && 'on')} aria-pressed={weighted} onClick={() => onChange({ ...config, split: 'weighted', weights: equalShares(ids) })}>Weighted %</button>
          </div>
        </div>
      </div>

      <span className="lbl">{isRep ? 'Call reps' : 'Delivery agents or partners'}</span>
      {ids.length > 0 && (
        <div className="agl">
          {ids.map((id) => (
            <span key={id} className="agc">
              <b>{nameOf(id)}</b>
              {weighted && (
                <>
                  <input type="number" min={0} max={100} aria-label={`Weight of ${nameOf(id)}`} value={weights[id] ?? 0} onChange={(e) => setWeight(id, e.target.value)} />
                  <span aria-hidden>%</span>
                </>
              )}
              <button type="button" aria-label={`Remove ${nameOf(id)}`} onClick={() => remove(id)}><X size={14} /></button>
            </span>
          ))}
        </div>
      )}
      <div style={{ marginTop: 10, maxWidth: 320 }}>
        <Select compact label="Add a person" value="" onChange={(e) => e.target.value && add(Number(e.target.value))} disabled={pool.length === 0}>
          <option value="">{pool.length === 0 ? (ids.length ? 'Everyone is added' : 'No one to pick') : 'Add a person'}</option>
          {pool.map((p) => <option key={p.id} value={p.id} disabled={p.unavailable}>{p.name}{p.unavailable ? ' (not available today)' : ''}</option>)}
        </Select>
      </div>
      <p className="hint" style={{ marginTop: 10 }}>
        {weighted
          ? 'The shares add up to 100%. Change one and the others adjust.'
          : ids.length > 1 ? 'Each person gets the same share, in turn.' : 'Orders go to this person. Add more to share them.'}
      </p>
    </>
  );
}
