import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NAV_GROUPS } from '../../components/shell/navModel';

// PRD ST-16 (M12 review): the Customer reps page is dropped from the sidebar; its old URL lands on Staff & roles.
const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', '..', rel), 'utf8');

describe('Customer reps is dropped', () => {
  it('the sidebar has no Customer reps item', () => {
    const items = NAV_GROUPS.flatMap((g) => g.items);
    expect(items.some((i) => i.key === 'customerReps' || i.label === 'Customer reps' || i.to === '/customer-reps')).toBe(false);
  });

  it('/customer-reps redirects to /staff and App no longer loads the page', () => {
    const app = read('App.tsx');
    expect(app).toMatch(/<Route path="customer-reps" element=\{<Navigate to="\/staff" replace \/>\} \/>/);
    expect(app).not.toContain("pages/CustomerReps");
  });

  it('the old URLs redirect outside the AccessGate, so the owner is not stopped by "no access" before the redirect', () => {
    const app = read('App.tsx');
    const gate = app.indexOf('<Route element={<AccessGate />}>');
    for (const re of [
      /<Route path="customer-reps" element=\{<Navigate to="\/staff" replace \/>\} \/>/,
      /<Route path="deliveries" element=\{<Navigate to="\/delivery-agents" replace \/>\} \/>/,
    ]) {
      const at = app.search(re);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(gate);
    }
  });
});
