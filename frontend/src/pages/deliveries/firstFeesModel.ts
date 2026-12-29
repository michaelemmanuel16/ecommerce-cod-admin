import type { FeeBasis, FeeOutcome, NewFeeRule } from '../../services/delivery-partners.service';
import { todayYmd } from '../../utils/format';
import { DELIVERY_FEE, FEE_OUTCOMES } from './model';

export interface FirstFeesForm {
  fees: Record<FeeOutcome, { amount: string; basis: FeeBasis }>;
  /** YYYY-MM-DD, one date for the three rules. */
  validFrom: string;
}
export type FirstFeesErrors = Partial<Record<FeeOutcome | 'validFrom', string>>;

export const blankFirstFees = (): FirstFeesForm => ({
  fees: { delivered: { amount: '', basis: 'flat' }, failed: { amount: '', basis: 'flat' }, returned: { amount: '', basis: 'flat' } },
  validFrom: todayYmd(),
});

/** All three are asked for: an empty fee would book 0 with nobody deciding it. */
export function checkFirstFees({ fees, validFrom }: FirstFeesForm): FirstFeesErrors {
  const errors: FirstFeesErrors = {};
  for (const o of FEE_OUTCOMES) {
    const amount = fees[o].amount.trim();
    if (amount === '') errors[o] = 'Enter a fee, or 0 for no fee';
    else if (!(Number(amount) >= 0)) errors[o] = `The ${DELIVERY_FEE.toLowerCase()} must be a number of 0 or more`;
    else if (fees[o].basis === 'percent' && Number(amount) > 100) errors[o] = 'A percent fee cannot be above 100';
  }
  if (!validFrom) errors.validFrom = 'Pick a date';
  return errors;
}

export const firstFeeRules = ({ fees, validFrom }: FirstFeesForm): NewFeeRule[] =>
  FEE_OUTCOMES.map((outcome) => ({ outcome, basis: fees[outcome].basis, amount: fees[outcome].amount.trim(), validFrom }));
