import { describe, it, expect } from 'vitest';
import { DEFAULT_VIEW, listParams, MAX_IDS, parseView, presetOf, presetRange, rangeOf, rangePhrase, writeView } from '../../pages/orders/urlState';

const NOW = new Date('2026-10-22T10:00:00Z');

describe('Orders URL state (M3-T43)', () => {
  it('the plain page has a plain URL', () => {
    expect(writeView(DEFAULT_VIEW).toString()).toBe('');
    expect(parseView(new URLSearchParams(''))).toEqual(DEFAULT_VIEW);
  });

  it('round trips every field', () => {
    const view = {
      tab: 'payment_issues' as const, page: 3, q: '#24118', sort: { by: 'customer' as const, dir: 'asc' as const }, size: 75,
      from: '2026-09-01', to: '2026-09-30', basis: 'delivery' as const, product: 4, agent: 5, rep: 'none' as const, flagged: true, failure: 'refused' as const, ids: [7, 8, 9],
    };
    expect(parseView(writeView(view))).toEqual(view);
  });

  it('drops values it does not accept', () => {
    const v = parseView(new URLSearchParams('status=x&page=-2&sort=hack&size=30&from=2026-01-01&rep=abc&product=0&basis=nope'));
    expect(v).toEqual(DEFAULT_VIEW);
  });

  it('ids (the orders an import made): numbers only, at most 2,000, and they replace the date range', () => {
    expect(parseView(new URLSearchParams('ids=5,6,7')).ids).toEqual([5, 6, 7]);
    expect(parseView(new URLSearchParams('ids=5,x')).ids).toBeNull();
    expect(parseView(new URLSearchParams(`ids=${Array.from({ length: MAX_IDS + 1 }, (_, i) => i + 1).join(',')}`)).ids).toBeNull();
    const params = listParams(parseView(new URLSearchParams('ids=5,6')), 25, NOW);
    expect(params.ids).toBe('5,6');
    expect(params.startDate).toBeUndefined();
    expect(listParams(DEFAULT_VIEW, 25, NOW).ids).toBeUndefined();
  });

  it('failure (from the Deliveries reasons card): a known reason only, sent to the API as failureReason', () => {
    expect(parseView(new URLSearchParams('failure=not_reachable')).failure).toBe('not_reachable');
    expect(parseView(new URLSearchParams('failure=hack')).failure).toBeNull();
    expect(listParams(parseView(new URLSearchParams('failure=refused')), 25, NOW).failureReason).toBe('refused');
    expect(listParams(DEFAULT_VIEW, 25, NOW).failureReason).toBeUndefined();
  });

  it('All time on a closing-date basis sends no dates, so the server lists closed orders with no date; other ranges and the order-date basis send them', () => {
    const allDelivery = listParams(parseView(new URLSearchParams('from=2000-01-01&to=2099-12-31&basis=delivery')), 25, NOW);
    expect(allDelivery.startDate).toBeUndefined();
    expect(allDelivery.endDate).toBeUndefined();
    expect(allDelivery.dateBasis).toBe('delivery');
    expect(listParams(parseView(new URLSearchParams('from=2026-10-01&to=2026-10-31&basis=delivery')), 25, NOW).startDate).toBe('2026-10-01');
    expect(listParams(parseView(new URLSearchParams('from=2000-01-01&to=2099-12-31')), 25, NOW).startDate).toBe('2000-01-01');
  });

  it('basis=closed (the reasons card) is kept and sent as dateBasis; the default and delivery basis are unchanged', () => {
    const view = parseView(new URLSearchParams('failure=refused&from=2026-10-01&to=2026-10-17&basis=closed'));
    expect(view.basis).toBe('closed');
    expect(listParams(view, 25, NOW).dateBasis).toBe('closed');
    expect(writeView(view).get('basis')).toBe('closed');
    expect(parseView(new URLSearchParams('basis=delivery')).basis).toBe('delivery');
    expect(parseView(new URLSearchParams('basis=junk')).basis).toBe('created');
    expect(listParams(DEFAULT_VIEW, 25, NOW).dateBasis).toBe('created');
  });

  it('presets, in Africa/Accra (UTC) dates', () => {
    expect(presetRange('today', NOW)).toEqual({ from: '2026-10-22', to: '2026-10-22' });
    expect(presetRange('yesterday', NOW)).toEqual({ from: '2026-10-21', to: '2026-10-21' });
    expect(presetRange('last7', NOW)).toEqual({ from: '2026-10-16', to: '2026-10-22' });
    expect(presetRange('month', NOW)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(presetRange('lastMonth', NOW)).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(presetRange('lastMonth', new Date('2026-01-05T00:00:00Z'))).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(presetOf({ from: '2026-10-01', to: '2026-10-31' }, NOW)).toBe('month');
    expect(presetOf({ from: '2026-10-02', to: '2026-10-31' }, NOW)).toBe('custom');
  });

  it('the default range is the last 30 days, and All time is a preset', () => {
    expect(rangeOf(DEFAULT_VIEW, NOW)).toEqual({ from: '2026-09-23', to: '2026-10-22' });
    expect(listParams(DEFAULT_VIEW, 25, NOW)).toMatchObject({ startDate: '2026-09-23', endDate: '2026-10-22' });
    // on the 1st the old default (this month) held one day
    const first = new Date('2026-12-01T08:00:00Z');
    expect(rangeOf(DEFAULT_VIEW, first)).toEqual({ from: '2026-11-02', to: '2026-12-01' });
    expect(presetOf(rangeOf(DEFAULT_VIEW, NOW), NOW)).toBe('last30');
    const all = presetRange('all', NOW);
    expect(presetOf(all, NOW)).toBe('all');
    expect(rangePhrase(all, NOW)).toBe('across all time');
    expect(rangePhrase(presetRange('last30', NOW), NOW)).toBe('in the last 30 days');
    expect(parseView(writeView({ ...DEFAULT_VIEW, ...all })).from).toBe(all.from);
  });

  it('words the range for the page sub-line', () => {
    expect(rangePhrase(presetRange('month', NOW), NOW)).toBe('in October');
    expect(rangePhrase({ from: '2026-10-03', to: '2026-10-09' }, NOW)).toBe('from 3 Oct to 9 Oct');
  });
});
