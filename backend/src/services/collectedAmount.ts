import { AppError } from '../middleware/errorHandler';
import { TransactionClient } from '../utils/prisma';
import * as Money from '../utils/money';

/**
 * The amount a delivery partner collected, carried on the move to `delivered` (orders_update_status `collectedAmount`).
 * The partner pays what it collected, so the order is brought to that figure BEFORE revenue posts: revenue, collection, partner
 * balance and the delivery fee then all read the right amount through the normal path. The collected amount always wins.
 *
 *  lower  -> the discount goes up by the gap, so total and COD equal the collected amount. Items and stock do not change
 *            (we do not know how many units the customer kept).
 *  higher -> a whole number of extra units of a single-line order at its unit price raises the quantity (fulfilment then takes
 *            the extra units out). Any other gap changes the money only: total and COD go to the collected amount, and the
 *            quantity and the stock stay as they are.
 *
 * An empty or zero COD amount says nothing about the units, so it never adds any: the collected amount is then compared with what
 * was left to pay (the total less a deposit already paid).
 */
export interface CollectedPlan {
  kind: 'none' | 'discount' | 'quantity' | 'amount';
  previous: Money.Money;
  collected: Money.Money;
  /** discount: the amount added to the discount */
  discount?: Money.Money;
  /** quantity: the line, the units added and the amount they add */
  itemId?: number;
  extraUnits?: number;
  unitPrice?: Money.Money;
  addedAmount?: Money.Money;
  /** amount: the new order total */
  total?: Money.Money;
}

type PlanOrder = {
  totalAmount: Money.MoneyInput;
  codAmount: Money.MoneyInput | null;
  /** Paid online before the delivery. It stays in the order total on top of what the partner collects. */
  depositPaid: Money.MoneyInput;
  orderItems: Array<{ id: number; quantity: number; unitPrice: Money.MoneyInput }>;
};

const refuse = (message: string) => new AppError(message, 400, 'COLLECTED_AMOUNT_MISMATCH');

/** Decide what the collected amount does to the order. Throws the AppError that says why it cannot. Writes nothing. */
export function planCollectedAmount(order: PlanOrder, collectedInput: Money.MoneyInput): CollectedPlan {
  const collected = Money.parse(collectedInput);
  if (collected.lte(0)) throw refuse('The collected amount must be above 0.');

  const deposit = Money.parse(order.depositPaid);
  const due = Money.parse(order.totalAmount).sub(deposit);
  const hasCod = Money.isNonZero(order.codAmount);
  const previous = hasCod ? Money.parse(order.codAmount!) : due;
  if (hasCod && collected.eq(previous)) return { kind: 'none', previous, collected };

  if (collected.lt(previous)) {
    const discount = previous.sub(collected);
    if (Money.parse(order.totalAmount).lt(discount)) {
      throw refuse(`The order total is below the ${Money.toApi(discount)} gap, so the collected amount ${Money.toApi(collected)} cannot be applied.`);
    }
    return { kind: 'discount', previous, collected, discount };
  }

  // Units are added only when the COD amount is a figure to trust: set, and equal to what was left to pay
  const [line] = order.orderItems;
  if (hasCod && previous.eq(due) && order.orderItems.length === 1 && Money.parse(line.unitPrice).gt(0)) {
    const gap = collected.sub(previous);
    const unitPrice = Money.parse(line.unitPrice);
    const units = gap.div(unitPrice);
    if (units.isInteger() && units.gte(1)) {
      return { kind: 'quantity', previous, collected, itemId: line.id, extraUnits: units.toNumber(), unitPrice, addedAmount: gap };
    }
  }
  return { kind: 'amount', previous, collected, total: collected.add(deposit) };
}

/** The words saved on the order history row. */
export const collectedNote = (plan: CollectedPlan): string => `Partner collected ${Money.toApi(plan.collected)}, order was ${Money.toApi(plan.previous)}`;

/** What the plan changes on the order, in words, for a preview. */
export function collectedChange(plan: CollectedPlan): string {
  if (plan.kind === 'none') return 'no change';
  if (plan.kind === 'discount') return `discount +${Money.toApi(plan.discount!)}`;
  if (plan.kind === 'quantity') return `quantity +${plan.extraUnits}`;
  return `total ${Money.toApi(plan.total!)}, quantity stays the same`;
}

/** Write the plan in the move's transaction. */
export async function applyCollectedPlan(tx: TransactionClient, orderId: number, plan: CollectedPlan): Promise<void> {
  // The COD amount is set, not raised or lowered: it can be empty before
  const codAmount = plan.collected;
  if (plan.kind === 'discount') {
    await tx.order.update({
      where: { id: orderId },
      data: { discount: { increment: plan.discount! }, totalAmount: { decrement: plan.discount! }, codAmount },
    });
  } else if (plan.kind === 'quantity') {
    const item = await tx.orderItem.findUniqueOrThrow({ where: { id: plan.itemId! }, select: { quantity: true } });
    const quantity = item.quantity + plan.extraUnits!;
    await tx.orderItem.update({ where: { id: plan.itemId! }, data: { quantity, totalPrice: Money.mul(plan.unitPrice!, quantity) } });
    await tx.order.update({
      where: { id: orderId },
      data: { subtotal: { increment: plan.addedAmount! }, totalAmount: { increment: plan.addedAmount! }, codAmount },
    });
  } else if (plan.kind === 'amount') {
    // The subtotal stays the sum of the lines: nobody bought another unit
    await tx.order.update({ where: { id: orderId }, data: { totalAmount: plan.total!, codAmount } });
  }
}
