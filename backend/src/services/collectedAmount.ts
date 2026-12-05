import { AppError } from '../middleware/errorHandler';
import { TransactionClient } from '../utils/prisma';
import * as Money from '../utils/money';

/**
 * The amount a delivery partner collected, carried on the move to `delivered` (orders_update_status `collectedAmount`).
 * Logiswift pays what it collected, so the order is brought to that figure BEFORE revenue posts: revenue, collection, partner
 * balance and the delivery fee then all read the right amount through the normal path.
 *
 *  lower  -> the discount goes up by the gap, so total and COD equal the collected amount. Items and stock do not change
 *            (we do not know how many units the customer kept).
 *  higher -> only when the gap is a whole number of extra units of a single-line order at its unit price: the quantity goes up
 *            (fulfilment then takes the extra units out). Any other gap is refused.
 */
export interface CollectedPlan {
  kind: 'none' | 'discount' | 'quantity';
  previous: Money.Money;
  collected: Money.Money;
  /** discount: the amount added to the discount */
  discount?: Money.Money;
  /** quantity: the line, the units added and the amount they add */
  itemId?: number;
  extraUnits?: number;
  unitPrice?: Money.Money;
  addedAmount?: Money.Money;
}

type PlanOrder = {
  totalAmount: Money.MoneyInput;
  codAmount: Money.MoneyInput | null;
  orderItems: Array<{ id: number; quantity: number; unitPrice: Money.MoneyInput }>;
};

const refuse = (message: string) => new AppError(message, 400, 'COLLECTED_AMOUNT_MISMATCH');

/** Decide what the collected amount does to the order. Throws the AppError that says why it cannot. Writes nothing. */
export function planCollectedAmount(order: PlanOrder, collectedInput: Money.MoneyInput): CollectedPlan {
  const collected = Money.parse(collectedInput);
  const previous = Money.orZero(order.codAmount);
  if (collected.lte(0)) throw refuse('The collected amount must be above 0.');
  if (collected.eq(previous)) return { kind: 'none', previous, collected };

  if (collected.lt(previous)) {
    const discount = previous.sub(collected);
    if (Money.parse(order.totalAmount).lt(discount)) {
      throw refuse(`The order total is below the ${Money.toApi(discount)} gap, so the collected amount ${Money.toApi(collected)} cannot be applied.`);
    }
    return { kind: 'discount', previous, collected, discount };
  }

  const gap = collected.sub(previous);
  const [line] = order.orderItems;
  if (order.orderItems.length === 1 && Money.parse(line.unitPrice).gt(0)) {
    const unitPrice = Money.parse(line.unitPrice);
    const units = gap.div(unitPrice);
    if (units.isInteger() && units.gte(1)) {
      return { kind: 'quantity', previous, collected, itemId: line.id, extraUnits: units.toNumber(), unitPrice, addedAmount: gap };
    }
  }
  throw refuse(
    `Logiswift collected ${Money.toApi(collected)} but the order is ${Money.toApi(previous)}. A higher amount is accepted only when it adds a whole number of units of a single-line order at its unit price. Fix the order by hand.`,
  );
}

/** The words saved on the order history row. */
export const collectedNote = (plan: CollectedPlan): string => `Logiswift collected ${Money.toApi(plan.collected)}, app had ${Money.toApi(plan.previous)}`;

/** Write the plan in the move's transaction. */
export async function applyCollectedPlan(tx: TransactionClient, orderId: number, plan: CollectedPlan): Promise<void> {
  if (plan.kind === 'discount') {
    await tx.order.update({
      where: { id: orderId },
      data: {
        discount: { increment: plan.discount! },
        totalAmount: { decrement: plan.discount! },
        codAmount: { decrement: plan.discount! },
      },
    });
  } else if (plan.kind === 'quantity') {
    const item = await tx.orderItem.findUniqueOrThrow({ where: { id: plan.itemId! }, select: { quantity: true } });
    const quantity = item.quantity + plan.extraUnits!;
    await tx.orderItem.update({ where: { id: plan.itemId! }, data: { quantity, totalPrice: Money.mul(plan.unitPrice!, quantity) } });
    await tx.order.update({
      where: { id: orderId },
      data: {
        subtotal: { increment: plan.addedAmount! },
        totalAmount: { increment: plan.addedAmount! },
        codAmount: { increment: plan.addedAmount! },
      },
    });
  }
}
