import { OrderStatus, Prisma } from '@prisma/client';

/**
 * An order that reached an outcome inside `range`. The outcome day is not the day the order was placed: an order
 * placed on 30 Nov and delivered on 1 Dec belongs to 1 Dec on the agent's screens.
 * delivered: deliveryDate. returned: returnedAt. failed_delivery has no outcome column, so its last change
 * (updatedAt, the failed attempt) is the day.
 */
export type OutcomeStatus = Extract<OrderStatus, 'delivered' | 'failed_delivery' | 'returned'>;

export function outcomeIn(status: OutcomeStatus, range: Prisma.DateTimeFilter): Prisma.OrderWhereInput {
  switch (status) {
    case 'delivered': return { status, deliveryDate: range };
    case 'returned': return { status, returnedAt: range };
    case 'failed_delivery': return { status, updatedAt: range };
    default: {
      const unreachable: never = status;
      throw new Error(`No outcome date for status ${String(unreachable)}`);
    }
  }
}
