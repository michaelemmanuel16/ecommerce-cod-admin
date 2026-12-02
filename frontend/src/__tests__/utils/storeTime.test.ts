import { describe, it, expect } from 'vitest';
import { storeClock, storeDate, storeDateTime, storeDay, storeDayLabel } from '../../utils/format';
import { shortDateTime } from '../../pages/inventory/model';
import { accraTime } from '../../pages/orders/drawer/model';

describe('store time on agent screens', () => {
  it('shows the same minute as the order timeline, whatever the browser zone', () => {
    const iso = '2026-12-01T04:46:00.000Z';
    expect(storeClock(iso)).toBe('04:46');
    expect(storeDateTime(iso)).toBe('1 Dec 2026, 04:46');
    expect(shortDateTime(iso)).toBe(accraTime(iso));
    expect(storeDate(iso)).toBe('1 Dec 2026');
  });

  it('a day is the store day, not the browser day', () => {
    // 00:30 in Lagos (+01:00) on 1 Dec is still 30 Nov in Accra (UTC)
    expect(storeDay('2026-12-01T00:30:00+01:00')).toBe('2026-11-30');
    expect(storeDay('2026-12-01T23:30:00Z')).toBe('2026-12-01');
  });

  it('a bad value shows nothing', () => {
    expect(storeClock('nope')).toBe('');
    expect(storeDateTime('nope')).toBe('');
    expect(storeDate('nope')).toBe('');
    expect(storeDayLabel(new Date('nope'))).toBe('');
    expect(storeDay('nope')).toBe('');
  });

  it('a good value still gives a day label', () => {
    expect(storeDayLabel(new Date('2026-12-01T10:00:00Z'))).toMatch(/^Tue,? 1 Dec$/);
    expect(storeDay('2026-12-01T10:00:00Z')).toBe('2026-12-01');
  });
});
