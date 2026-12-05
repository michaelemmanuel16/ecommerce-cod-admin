/**
 * The plan for the amount a delivery partner collected (collectedAmount on the move to delivered): lower becomes discount, a
 * higher amount only as whole extra units of a single-line order, everything else is refused. Pure: no database.
 */
import { describe, it, expect } from '@jest/globals';
import { planCollectedAmount, collectedNote } from '../../services/collectedAmount';
import { needsConfirm, movesMoney } from '../../config/confirmRules';

const order = (cod: number | null, items = [{ id: 1, quantity: 1, unitPrice: 200 }], total = cod ?? 0) => ({ totalAmount: total, codAmount: cod, orderItems: items });

describe('planCollectedAmount', () => {
  it('does nothing when the amounts match', () => {
    expect(planCollectedAmount(order(400), 400).kind).toBe('none');
    expect(planCollectedAmount(order(400), '400.00').kind).toBe('none');
  });

  it('a lower amount raises the discount by the gap', () => {
    const plan = planCollectedAmount(order(400), 200);
    expect(plan).toMatchObject({ kind: 'discount' });
    expect(plan.discount!.toString()).toBe('200');
    expect(collectedNote(plan)).toBe('Logiswift collected 200.00, app had 400.00');
  });

  it('a higher amount of one more unit raises the quantity', () => {
    const plan = planCollectedAmount(order(200), 400);
    expect(plan).toMatchObject({ kind: 'quantity', itemId: 1, extraUnits: 1 });
    expect(plan.addedAmount!.toString()).toBe('200');
  });

  it('a higher amount of two more units raises the quantity by two', () => {
    expect(planCollectedAmount(order(200), 600)).toMatchObject({ kind: 'quantity', extraUnits: 2 });
  });

  it('a higher amount that is not whole units is refused', () => {
    expect(() => planCollectedAmount(order(200), 350)).toThrow(/whole number of units/);
  });

  it('a higher amount on an order with two lines is refused', () => {
    const items = [{ id: 1, quantity: 1, unitPrice: 100 }, { id: 2, quantity: 1, unitPrice: 100 }];
    expect(() => planCollectedAmount(order(200, items), 300)).toThrow(/single-line/);
  });

  it('a higher amount on an order with no COD amount is refused unless it is whole units', () => {
    expect(() => planCollectedAmount(order(null), 150)).toThrow(/whole number of units/);
  });

  it('zero or negative is refused', () => {
    expect(() => planCollectedAmount(order(400), 0)).toThrow(/above 0/);
    expect(() => planCollectedAmount(order(400), -5)).toThrow(/above 0/);
  });

  it('a gap larger than the order total is refused', () => {
    expect(() => planCollectedAmount(order(400, undefined, 100), 50)).toThrow(/total is below/);
  });
});

describe('confirmFields in the confirm rule', () => {
  const tool = { name: 'orders_update_status' as const, money: false, destructive: false, confirmFields: ['collectedAmount'] };
  const freeRole = { admin: false, free: ['update_order_status'] };

  it('a plain status move stays free for a role whose switch is on', () => {
    expect(needsConfirm(tool, freeRole, { orderId: 1, status: 'delivered' })).toBe(false);
    expect(movesMoney(tool, { orderId: 1, status: 'delivered' })).toBe(false);
  });

  it('a call that sets the collected amount waits for a confirm, whatever the switch says', () => {
    expect(needsConfirm(tool, freeRole, { orderId: 1, status: 'delivered', collectedAmount: 200 })).toBe(true);
    expect(movesMoney(tool, { orderId: 1, status: 'delivered', collectedAmount: 200 })).toBe(true);
  });
});
