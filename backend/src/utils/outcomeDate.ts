import { OrderStatus, Prisma } from '@prisma/client';

/**
 * An order that reached an outcome inside `range`. The outcome day is not the day the order was placed: an order
 * placed on 30 Nov and delivered on 1 Dec belongs to 1 Dec on the agent's screens.
 * delivered: deliveryDate. returned: returnedAt. failed_delivery has no outcome column, so its last change
 * (updatedAt, the failed attempt) is the day.
 */
export function outcomeIn(status: OrderStatus, range: Prisma.DateTimeFilter): Prisma.OrderWhereInput {
  if (status === 'delivered') return { status, deliveryDate: range };
  if (status === 'returned') return { status, returnedAt: range };
  return { status, updatedAt: range };
}
