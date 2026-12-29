import { Input, Select } from '../../components/ui-v2';
import type { FeeBasis, FeeOutcome } from '../../services/delivery-partners.service';
import { DELIVERY_FEE, FEE_OUTCOMES, FEE_OUTCOME_LABEL } from './model';
import type { FirstFeesErrors, FirstFeesForm } from './firstFeesModel';

interface FirstFeesProps {
  value: FirstFeesForm;
  errors: FirstFeesErrors;
  onChange: (value: FirstFeesForm) => void;
}

/** The three delivery fees asked for while a partner is created (Add delivery partner, and Invite a person), so the first order already has its fee. */
export function FirstFees({ value, errors, onChange }: FirstFeesProps) {
  const set = (outcome: FeeOutcome, patch: Partial<{ amount: string; basis: FeeBasis }>) =>
    onChange({ ...value, fees: { ...value.fees, [outcome]: { ...value.fees[outcome], ...patch } } });
  return (
    <fieldset className="firstfees span2">
      <legend>{DELIVERY_FEE}s</legend>
      <p className="hint">What the partner keeps from the cash for each outcome. Enter 0 where it keeps nothing.</p>
      {FEE_OUTCOMES.map((o) => (
        <div key={o} className="two2">
          <Input label={`${FEE_OUTCOME_LABEL[o]} ${DELIVERY_FEE.toLowerCase()}`} type="number" min={0} step="0.01" inputMode="decimal" value={value.fees[o].amount} error={errors[o]} onChange={(e) => set(o, { amount: e.target.value })} />
          <Select label={`${FEE_OUTCOME_LABEL[o]} basis`} value={value.fees[o].basis} onChange={(e) => set(o, { basis: e.target.value as FeeBasis })}>
            <option value="flat">Flat amount</option>
            <option value="percent">Percent of order total</option>
          </Select>
        </div>
      ))}
      <Input label="Fees start on" type="date" value={value.validFrom} error={errors.validFrom} hint="Pick an earlier date if you will add older orders of this partner." onChange={(e) => onChange({ ...value, validFrom: e.target.value })} />
    </fieldset>
  );
}
