import { describe, it, expect } from 'vitest';
import { calloutTop } from '../../pages/dashboard/blocks/ChartCard';

// The "Today, 1 Dec" callout is 44px tall and sits 7px below its point; the x-axis labels take the bottom 30px of the 230px chart.
describe('calloutTop', () => {
  it('sits 7px below a point in the upper part of the plot', () => {
    expect(calloutTop(60)).toBe(67);
  });

  it('moves above a point near the bottom, so it does not cover the x-axis labels', () => {
    const top = calloutTop(198); // GH₵0 on day one: the point is on the baseline
    expect(top).toBe(198 - 7 - 44);
    expect(top + 44).toBeLessThanOrEqual(198);
  });
});
