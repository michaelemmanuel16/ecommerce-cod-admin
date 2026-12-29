/**
 * The plan for the amount a delivery partner collected (collectedAmount on the move to delivered): lower becomes discount, a
 * higher amount adds whole units of a single-line order or, for any other gap, changes the money only. Pure: no database.
 */
import { describe, it, expect } from '@jest/globals';
import { planCollectedAmount, collectedNote } from '../../services/collectedAmount';
import { needsConfirm, movesMoney } from '../../config/confirmRules';

const order = (cod: number | null, items = [{ id: 1, quantity: 1, unitPrice: 200 }], total = cod ?? 0, depositPaid = 0) => ({ totalAmount: total, codAmount: cod, depositPaid, orderItems: items });

describe('planCollectedAmount', () => {
  it('does nothing when the amounts match', () => {
    expect(planCollectedAmount(order(400), 400).kind).toBe('none');
    expect(planCollectedAmount(order(400), '400.00').kind).toBe('none');
  });

  it('a lower amount raises the discount by the gap', () => {
    const plan = planCollectedAmount(order(400), 200);
    expect(plan).toMatchObject({ kind: 'discount' });
    expect(plan.discount!.toString()).toBe('200');
    expect(collectedNote(plan)).toBe('Partner collected 200.00, order was 400.00');
  });

  it('a higher amount of one more unit raises the quantity', () => {
    const plan = planCollectedAmount(order(200), 400);
    expect(plan).toMatchObject({ kind: 'quantity', itemId: 1, extraUnits: 1 });
    expect(plan.addedAmount!.toString()).toBe('200');
  });

  it('a higher amount of two more units raises the quantity by two', () => {
    expect(planCollectedAmount(order(200), 600)).toMatchObject({ kind: 'quantity', extraUnits: 2 });
  });

  it.each([
    ['400 collected 500', order(400, [{ id: 1, quantity: 1, unitPrice: 400 }]), 500, '400', '500'],
    ['250 collected 400', order(250, [{ id: 1, quantity: 1, unitPrice: 250 }]), 400, '250', '400'],
    ['two lines, a gap of one unit', order(200, [{ id: 1, quantity: 1, unitPrice: 100 }, { id: 2, quantity: 1, unitPrice: 100 }]), 300, '200', '300'],
    ['a free line', order(200, [{ id: 1, quantity: 1, unitPrice: 0 }]), 300, '200', '300'],
    ['a deposit stays in the total', order(400, [{ id: 1, quantity: 1, unitPrice: 500 }], 500, 100), 450, '400', '550'],
    // The COD amount is behind the total: the gap says nothing about units, and the total goes to what was collected
    ['a COD amount that is not the total', order(200, [{ id: 1, quantity: 2, unitPrice: 200 }], 400), 400, '200', '400'],
  ])('a higher amount that is not whole units changes the money only: %s', (_name, input, collected, previous, total) => {
    const plan = planCollectedAmount(input, collected);
    expect(plan.kind).toBe('amount');
    expect(plan.extraUnits).toBeUndefined();
    expect([plan.previous.toString(), plan.total!.toString()]).toEqual([previous, total]);
  });

  it.each([[null], [0]])('a COD amount of %s never adds units: the collected amount is compared with the order total', (cod) => {
    const at = (collected: number) => planCollectedAmount(order(cod, undefined, 200), collected);
    expect(at(400)).toMatchObject({ kind: 'amount' }); // two units' worth, still no unit
    expect(at(400).previous.toString()).toBe('200');
    expect(at(150)).toMatchObject({ kind: 'discount' });
    expect(at(150).discount!.toString()).toBe('50');
    // Equal to the total: the COD amount is still filled in, or no revenue would post
    expect(at(200)).toMatchObject({ kind: 'amount' });
    expect(at(200).total!.toString()).toBe('200');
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
