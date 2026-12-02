import { describe, it, expect } from 'vitest';
import { DEPOSIT_METHOD_LABELS } from '../../pages/financial/collections/model';

describe('deposit method labels', () => {
  it('Ghana says Cheque; the stored value stays "check"', () => {
    expect(DEPOSIT_METHOD_LABELS.check).toBe('Cheque');
    expect(Object.keys(DEPOSIT_METHOD_LABELS)).toContain('check');
  });
  it('the other methods read as words', () => {
    expect(DEPOSIT_METHOD_LABELS.mobile_money).toBe('Mobile money');
    expect(DEPOSIT_METHOD_LABELS.bank_transfer).toBe('Bank transfer');
  });
});
