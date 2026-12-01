import { dayRangeLabel } from '../../../services/finance/statementsService';

describe('dayRangeLabel (monthly P&L column header)', () => {
  it('writes a range from the 2nd day on', () => {
    expect(dayRangeLabel(17, 'Oct')).toBe('1-17 Oct');
    expect(dayRangeLabel(30, 'Nov')).toBe('1-30 Nov');
  });

  it('writes one day, not "1-1", on the 1st', () => {
    expect(dayRangeLabel(1, 'Nov')).toBe('1 Nov');
    expect(dayRangeLabel(1, 'Dec')).toBe('1 Dec');
  });
});
