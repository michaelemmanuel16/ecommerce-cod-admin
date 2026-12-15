import { describe, it, expect, beforeEach } from 'vitest';
import { useConfigStore } from '../../stores/configStore';
import { dayLabel, findingTitle, ledgerGapExplanation } from '../../pages/financial/findingsModel';

beforeEach(() => useConfigStore.setState({ currency: 'GHS' }));

describe('ledger gap row words', () => {
  it('writes the gap day from its text, with no time zone shift', () => {
    expect(dayLabel('2026-12-09')).toBe('9 Dec');
    expect(dayLabel('2026-01-01')).toBe('1 Jan');
  });

  it('titles a ledger gap with its day and other types with their label', () => {
    expect(findingTitle({ type: 'ledger_gap', subjectId: '2026-12-09' })).toBe('Ledger gap · 9 Dec');
    expect(findingTitle({ type: 'cash_gap', subjectId: 'x' })).toBe('Cash gap');
  });

  it('says which side holds the money', () => {
    expect(ledgerGapExplanation(200)).toBe('GH₵200 delivered but missing from the books');
    expect(ledgerGapExplanation(-200)).toBe('GH₵200 in the books but no delivered order matches');
    expect(ledgerGapExplanation(0)).toBeNull();
    expect(ledgerGapExplanation(null)).toBeNull();
  });
});
