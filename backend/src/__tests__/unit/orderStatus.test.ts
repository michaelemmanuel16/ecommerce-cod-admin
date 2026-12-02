/** M8b-T10 (COD-205): the order-based status rule, each branch and each edge. P = profit per delivered order = 100. */
import { describe, it, expect } from '@jest/globals';
import { orderStatus, LOW_DATA_FINISHED_ORDERS } from '../../services/marketing/marketingFunnelService';
import { noOrders } from '../../services/marketing/marketingAdRows';

const counts = (delivered: number, failed: number, open: number) => ({ ...noOrders(), orders: delivered + failed + open, delivered, finished: delivered + failed, open });
const base = { paused: false, hasProduct: true, profit: '100', productYieldPct: 50 };
/** 30 finished orders, 15 delivered: row yield 50%, same as the product yield, so a branch test can tell the two apart by changing one. */
const enough = (open = 0) => counts(15, 15, open);

describe('orderStatus', () => {
  it('the low data line is 30 finished orders', () => expect(LOW_DATA_FINISHED_ORDERS).toBe(30));

  it('Paused beats everything, Not mapped comes next', () => {
    expect(orderStatus({ ...base, paused: true, hasProduct: false, spend: 1, counts: enough() }).status).toBe('Paused');
    expect(orderStatus({ ...base, hasProduct: false, profit: null, spend: 1, counts: enough() }).status).toBe('Not mapped');
  });

  it('no profit per delivered order gives no status, never a guess', () => {
    expect(orderStatus({ ...base, profit: null, spend: 500, counts: enough() }).status).toBeNull();
  });

  it('every order finished: cost per delivered = spend / delivered; 85% of P is Winning, just over is On track', () => {
    const r = orderStatus({ ...base, spend: 1275, counts: enough() }); // 1275 / 15 = 85
    expect(r).toMatchObject({ status: 'Winning', lowData: false });
    expect(r.costPerDelivered?.toNumber()).toBe(85);
    expect(orderStatus({ ...base, spend: 1276, counts: enough() }).status).toBe('On track');
  });

  it('exactly P is On track, just over P is Over max CPA', () => {
    expect(orderStatus({ ...base, spend: 1500, counts: enough() }).status).toBe('On track'); // 100
    expect(orderStatus({ ...base, spend: 1501, counts: enough() }).status).toBe('Over max CPA');
  });

  it('open orders count at the row yield: expected delivered = delivered + open x yield', () => {
    // 15 delivered + 10 open x 50% = 20 expected; 2000 / 20 = 100 (On track). With the open orders ignored it would be 133 (Over).
    const r = orderStatus({ ...base, spend: 2000, counts: enough(10) });
    expect(r.expectedDelivered?.toNumber()).toBe(20);
    expect(r.status).toBe('On track');
  });

  it('a row with 30 finished orders uses its own yield, not the product yield', () => {
    // 24 of 30 delivered = 80%; 10 open -> 8 more. Expected 32, 3200 / 32 = 100. With the product yield 50% it would be 29 and 110 (Over).
    const r = orderStatus({ ...base, spend: 3200, counts: counts(24, 6, 10) });
    expect(r).toMatchObject({ status: 'On track', lowData: false });
  });

  it('under 30 finished orders: the product yield is used and lowData is set (29 low, 30 not)', () => {
    // 8 delivered of 10 finished (row yield 80% is ignored); 10 open x 50% = 5. Expected 13, 1300 / 13 = 100.
    const low = orderStatus({ ...base, spend: 1300, counts: counts(8, 2, 10) });
    expect(low).toMatchObject({ status: 'On track', lowData: true });
    expect(orderStatus({ ...base, spend: 1, counts: counts(10, 19, 0) }).lowData).toBe(true); // 29 finished
    expect(orderStatus({ ...base, spend: 1, counts: counts(10, 20, 0) }).lowData).toBe(false); // 30 finished
  });

  it('low data and the product has no yield: no expected delivered for open orders, so no cost for an all-open row; status null without profit', () => {
    const r = orderStatus({ ...base, productYieldPct: null, spend: 100, counts: counts(0, 0, 5) });
    expect(r.costPerDelivered).toBeNull();
    expect(r.status).toBe('Over max CPA'); // spend with nothing expected
  });

  it('spend with 0 orders is Over max CPA; spend 0 with 0 orders has no status', () => {
    expect(orderStatus({ ...base, spend: 500, counts: noOrders() })).toMatchObject({ status: 'Over max CPA', costPerDelivered: null, lowData: true });
    expect(orderStatus({ ...base, spend: 0, counts: noOrders() }).status).toBeNull();
  });

  it('spend with orders that all failed (nothing expected) is Over max CPA', () => {
    expect(orderStatus({ ...base, spend: 500, counts: counts(0, 3, 0) }).status).toBe('Over max CPA');
  });
});
