import { z } from 'zod';
import { OrderStatus } from '@prisma/client';
import { defineTool, registerToolDef } from './registry';
import { AppError } from '../middleware/errorHandler';
import { clearCache } from '../middleware/cache';
import { resolveTenantId } from '../utils/tenantContext';
import * as Money from '../utils/money';
import { orderLineName } from '../utils/orderLineName';
import orderService from '../services/orderService';
import { deliveredRevenue } from '../services/kpi/revenue';
import { rates } from '../services/kpi/rates';
import { STALE_REASON } from '../services/aiActionStore';
import { andList, moneyFormatter, words } from './previewText';
import { cursorId, dateRangeOut, idField, limitField, moneyField, nextCursorOf, periodField, requesterOf, storeRange, withCurrency, ymdField, ymdToUtcDate } from './shared';

/**
 * Order tools. Query logic lives in orderService; money is a 2-decimal string next to the tenant currency code.
 */

const ORDER_STATUSES = Object.values(OrderStatus) as [OrderStatus, ...OrderStatus[]];

/** deliveryDate (YYYY-MM-DD) as a date, or undefined. A calendar validity check on top of the schema's digit-shape regex (see ymdToUtcDate). The preview and the handler both run it. */
const calendarDate = (value: string | undefined): Date | undefined => (value ? ymdToUtcDate(value, 'deliveryDate') : undefined);

registerToolDef(defineTool({
  name: 'orders_search',
  description: 'Search orders by status, date range, customer, delivery agent, or keyword. Returns paginated results with customer and agent info.',
  input: z.object({
    status: z.enum(ORDER_STATUSES).optional(),
    dateFrom: ymdField.optional(),
    dateTo: ymdField.optional(),
    customerId: z.number().int().optional(),
    agentId: z.number().int().optional(),
    search: z.string().max(100).optional(),
    limit: limitField,
    cursor: z.string().optional(),
  }),
  money: true,
  handler: async (input) => {
    const { orders, hasMore } = await orderService.search({
      status: input.status,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      customerId: input.customerId,
      agentId: input.agentId,
      search: input.search,
      limit: input.limit,
      cursorId: cursorId(input.cursor),
    });
    return withCurrency({
      orders: orders.map((o) => ({
        id: o.id,
        status: o.status,
        totalAmount: Money.toApi(o.totalAmount),
        // Delivery destination: prefer the order's shipping fields, fall back to the customer record.
        deliveryAddress: o.deliveryAddress ?? o.customer?.address ?? null,
        deliveryState: o.deliveryState ?? o.customer?.state ?? null,
        createdAt: o.createdAt.toISOString(),
        customer: o.customer ? `${o.customer.firstName} ${o.customer.lastName}` : null,
        customerPhone: o.customer?.phoneNumber,
        customerAltPhone: o.customer?.alternatePhone ?? null,
        agent: o.deliveryAgent ? `${o.deliveryAgent.firstName} ${o.deliveryAgent.lastName}` : null,
        // Upsell rows point productId at the parent product; orderLineName picks the Source product name or the Headline.
        items: o.orderItems.map((i) => ({
          product: orderLineName(i, '') || undefined,
          qty: i.quantity,
          price: Money.toApi(i.unitPrice),
        })),
      })),
      total: orders.length,
      nextCursor: nextCursorOf(orders, hasMore),
    });
  },
}));

registerToolDef(defineTool({
  name: 'orders_summary',
  description: 'Order statistics for a period: orders placed and count by status (by order date), delivered revenue and delivered count (by delivery date), confirmationRate, deliverySuccessRate and orderToCashYield (percents, null when there is nothing to divide), and confirmedCount (orders placed in the period that were confirmed). Revenue is a 2-decimal string. dateTo is inclusive.',
  input: z.object({
    period: periodField(true),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
  }),
  money: true,
  handler: async (input) => {
    const { from, to } = storeRange(input.period, input.dateFrom, input.dateTo);
    const tenantId = resolveTenantId();

    const [statusCounts, revenue, rangeRates] = await Promise.all([
      orderService.statusCounts(from, to),
      deliveredRevenue(tenantId, from, to),
      rates(tenantId, from, to),
    ]);

    return withCurrency({
      period: input.period,
      dateRange: dateRangeOut(from, to),
      totalOrders: statusCounts.reduce((sum, s) => sum + s._count.id, 0),
      statusBreakdown: Object.fromEntries(statusCounts.map((s) => [s.status, s._count.id])),
      revenue: revenue.total.value,
      deliveredCount: revenue.deliveredOrders.value,
      confirmedCount: rangeRates.confirmationRate.detail?.confirmed ?? 0,
      confirmationRate: rangeRates.confirmationRate.value,
      deliverySuccessRate: rangeRates.deliverySuccessRate.value,
      orderToCashYield: rangeRates.orderToCashYield.value,
    });
  },
}));

registerToolDef(defineTool({
  name: 'orders_update_status',
  description: 'Update an order\'s fulfillment status. Writes an order-history audit row and, via the shared order service, adjusts inventory and (on delivered/returned) payment status and accounting entries. Idempotent: makes no change if the order is already in the requested status. Valid statuses: pending_confirmation, payment_pending, payment_failed, confirmed, preparing, ready_for_pickup, out_for_delivery, delivered, digital_delivered, failed_delivery, returned, cancelled. The order state machine applies: an invalid move returns an error with the moves that are allowed. Optionally accepts deliveryDate (YYYY-MM-DD) to record when a delivery actually happened — use it when reconciling past deliveries from a 3PL, otherwise the delivery date defaults to now. Optionally accepts collectedAmount (only with status delivered): the amount the delivery partner collected. When it differs from the order\'s COD amount the order is brought to it before revenue posts: a lower amount raises the discount; a higher one that is a whole number of extra units of a single-line order at its unit price raises the quantity; any other higher amount changes the order total only, not the quantity or the stock. It changes money, so it runs only after a confirm.',
  input: z.object({
    orderId: z.number().int().positive(),
    status: z.enum(ORDER_STATUSES),
    notes: z.string().max(500).optional(),
    // The real delivery date, for 3PL reconciliation where delivery happened days
    // ago. Only meaningful with status "delivered". Omitted => now.
    deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'deliveryDate must be YYYY-MM-DD').optional(),
    // What the partner collected (3PL reconciliation). Only with status "delivered"; a different amount changes the order's money.
    collectedAmount: moneyField.optional(),
    // A move with a deliveryDate more than 1 day in the past fires no workflows (3PL back-fill); true fires them anyway.
    runWorkflows: z.boolean().optional(),
  }),
  kind: 'write',
  // A collected amount changes the order's money: it always waits for a confirm, even for a role whose status switch is free.
  confirmFields: ['collectedAmount'],
  // M12-T07: the preview runs the state machine's checks for the same actor as the handler (`integration`), so a move that cannot run
  // shows its error here and nothing is saved. It adds what the move does to the ledger and stock.
  preview: async (input) => {
    const existing = await orderService.findForStatusUpdate(input.orderId);
    if (!existing) throw new AppError(`Order ${input.orderId} not found`, 404);
    calendarDate(input.deliveryDate);
    const move = await orderService.previewStatusUpdate(input.orderId, {
      status: input.status, actor: { kind: 'integration' }, collectedAmount: input.collectedAmount,
    });
    if (!move.changed) {
      return {
        summary: `Order ${input.orderId} is already ${words(input.status)}. No change.`,
        before: { status: existing.status },
        after: { status: existing.status },
      };
    }
    const { revenue, stock } = move.accounting;
    const formatMoney = await moneyFormatter();
    const amount = formatMoney(move.accounting.amount);
    const collectedText = move.collected
      ? ` The partner collected ${formatMoney(move.collected.collected)} and the order has ${formatMoney(move.collected.previous)}: the order is changed to match (${move.collected.change}).`
      : '';
    const effect = collectedText + (revenue === 'post' ? ` Posts revenue of ${amount} to the ledger and takes the stock out; payment status becomes collected.`
      : revenue === 'reverse' ? ` Reverses the ${amount} revenue entry and puts the stock back.`
      : stock === 'out' ? ' Takes the stock out; payment status becomes collected.'
      : stock === 'back' ? ' Puts the stock back.' : '');
    // F6: everything else the call does is shown too: the date it records, the workflows it forces, the note it saves
    const extras = [
      input.deliveryDate ? `delivered on ${input.deliveryDate}` : null,
      input.collectedAmount !== undefined ? `collected amount ${formatMoney(input.collectedAmount)}` : null,
      input.runWorkflows ? 'runs order workflows' : null,
      input.notes ? `saves the note "${input.notes.length > 60 ? `${input.notes.slice(0, 60)}...` : input.notes}"` : null,
    ].filter((x): x is string => x !== null);
    return {
      summary: `Move order ${input.orderId} from ${words(move.from)} to ${words(input.status)}${extras.length ? `, ${extras.join('; ')}` : ''}.${effect}`,
      before: { status: move.from },
      after: {
        status: input.status, accounting: move.accounting,
        ...(input.deliveryDate && { deliveryDate: input.deliveryDate }),
        ...(input.collectedAmount !== undefined && { collectedAmount: input.collectedAmount }),
        ...(input.runWorkflows !== undefined && { runWorkflows: input.runWorkflows }),
        ...(input.notes && { notes: input.notes }),
      },
    };
  },
  staleKey: async (input) => {
    const existing = await orderService.findForStatusUpdate(input.orderId);
    if (!existing) throw new AppError(`Order ${input.orderId} not found`, 404);
    // A collected amount is planned from the order's money, so the approval is only good while that money is unchanged: an edit of
    // the total, the COD amount or a line after the proposal makes the confirm stale.
    return {
      status: existing.status, statusVersion: existing.statusVersion,
      ...(input.collectedAmount !== undefined && { money: await orderService.collectedAmountInputs(input.orderId) }),
    };
  },
  // A write tool is MCP-only by default (defineTool): outside agents sync partner status through it.
  handler: async (input, _ctx, trace) => {
    const deliveryDate = calendarDate(input.deliveryDate);

    // Tenant-scoped lookup: an orderId of another tenant is not found, so this tool can never change another store's order.
    const existing = await orderService.findForStatusUpdate(input.orderId);
    if (!existing) throw new AppError(`Order ${input.orderId} not found`, 404);

    const customer = existing.customer ? `${existing.customer.firstName} ${existing.customer.lastName}` : null;
    const customerPhone = existing.customer?.phoneNumber ?? null;
    trace.resourceId = String(input.orderId);
    trace.before = { status: existing.status };

    // Idempotency guard: never re-run the status side effects (inventory movement, GL reversal, payment
    // collection) when the order is already in the requested status.
    if (existing.status === input.status) {
      trace.after = { status: existing.status };
      return {
        updated: false,
        orderId: input.orderId,
        status: existing.status,
        customer,
        customerPhone,
        message: `Order already in status "${input.status}"; no change made.`,
      };
    }

    // The shared service runs transitionOrder (state machine, M1): inventory, delivery date, paymentStatus, GL
    // reversal and the OrderHistory row are handled as in the app. The order history records the actor as
    // `integration` (D1) for now, whatever user the key has (the audit row holds that user). An INVALID_TRANSITION / STALE_ORDER error reaches the caller as the tool error.
    await orderService.updateOrderStatus(input.orderId, {
      status: input.status,
      notes: input.notes ?? 'Status updated via MCP',
      deliveryDate,
      collectedAmount: input.collectedAmount,
      runWorkflows: input.runWorkflows,
      actor: { kind: 'integration' },
    });
    trace.after = { status: input.status };
    // A status change moves the dashboard counts, as in the order controller
    clearCache('/api/analytics');

    return {
      updated: true,
      orderId: input.orderId,
      previousStatus: existing.status,
      newStatus: input.status,
      customer,
      customerPhone,
    };
  },
}));

// M12-T07: edit an order's fields and assign a rep or agent. Both go through orderService (the same methods the app's routes call:
// PUT /api/orders/:id, PATCH /api/orders/:id/assign-rep and /assign-agent). The status is not a field here: orders_update_status moves it.
const text = (max: number) => z.string().trim().max(max);

const orderUpdateInput = z.object({
  orderId: idField,
  customerName: text(200).optional(),
  customerEmail: text(254).optional(),
  customerPhone: text(30).optional(),
  alternatePhone: text(30).optional(),
  deliveryAddress: text(500).optional(),
  deliveryState: text(100).optional(),
  deliveryArea: text(100).optional(),
  notes: text(2000).optional(),
  discount: moneyField.optional(),
  totalAmount: moneyField.optional(),
  // The app asks "Update the number for all of this customer's orders?" and "The customer confirmed X, change the total?": a Yes is sent as true.
  confirmPhoneChange: z.boolean().optional(),
  confirmTotalChange: z.boolean().optional(),
});

/** A field of the edit in words for the summary: "totalAmount" -> "total", "deliveryState" -> "delivery state". */
const fieldText = (field: string): string => (field === 'totalAmount' ? 'total' : words(field));

/** The edit's fields: everything but the order id. The service decides which of them may change at the order's status. */
const editFields = ({ orderId: _orderId, ...fields }: z.infer<typeof orderUpdateInput>) => fields;

/** What an order edit depends on: any save to the order (version and time) changes it. */
const orderVersion = async (orderId: number) => {
  const existing = await orderService.findForStatusUpdate(orderId);
  if (!existing) throw new AppError(`Order ${orderId} not found`, 404);
  return { status: existing.status, statusVersion: existing.statusVersion, updatedAt: existing.updatedAt.toISOString() };
};

registerToolDef(defineTool({
  name: 'order_update',
  description: 'Edit an order\'s details: customerName, customerEmail, customerPhone, alternatePhone, deliveryAddress, deliveryState, deliveryArea, notes, discount, totalAmount. Which fields may change depends on the order\'s status, as in the app: before dispatch all of them, on the road contact, address and notes, once delivered or closed notes only (a refused field returns an error that says so). A new customerPhone that is also on the customer\'s other orders needs confirmPhoneChange: true; a new total on a confirmed order needs confirmTotalChange: true. Changes nothing when the values are already the same. To move the status use orders_update_status.',
  input: orderUpdateInput,
  kind: 'write',
  // F1 (M12-T15): the edit can change totalAmount and discount, so it is a money tool: its own switch (edit_orders) cannot be freed. The status switch is separate and stays freeable.
  money: true,
  // D10: only an input that sets one of these waits for a confirm; notes, address, phone and name edits run at once. (The input has no items, prices, quantities or delivery fee.)
  moneyFields: ['totalAmount', 'discount'],
  // The service's own planEdit runs here with no write: a locked field, a phone of another customer or an unconfirmed total throw as the edit would.
  preview: async (input, ctx) => {
    const fields = editFields(input);
    const plan = await orderService.previewUpdate(input.orderId, fields, requesterOf(ctx));
    if (plan.changed.length === 0) {
      return { summary: `Order ${input.orderId}: the values are already the same. No change.`, before: {}, after: {} };
    }
    return {
      summary: `Change ${andList(plan.changed.map((f) => `the ${fieldText(f)}`))} on order ${input.orderId}. The order is ${words(plan.status)}.`,
      before: plan.before,
      after: plan.after,
    };
  },
  staleKey: (input) => orderVersion(input.orderId),
  handler: async (input, ctx, trace) => {
    const requester = requesterOf(ctx);
    const fields = editFields(input);
    // The same checks as the edit, no write: gives the before and after for the audit row, and fails early with the edit's own error.
    const plan = await orderService.previewUpdate(input.orderId, fields, requester);
    trace.resourceId = String(input.orderId);
    trace.before = plan.before;
    trace.after = plan.after;
    if (plan.changed.length === 0) {
      return { updated: false, orderId: input.orderId, changed: [], message: 'The values are already the same; no change made.' };
    }
    // From a confirm: the order must still be the version the change was proposed on. updateOrder refuses (STALE_ORDER) if it was saved since.
    const saved = ctx.confirmedStaleKey as { updatedAt?: string; statusVersion?: number } | null | undefined;
    try {
      await orderService.updateOrder(input.orderId, { ...fields, ...(saved?.updatedAt && { updatedAt: saved.updatedAt }), ...(saved?.statusVersion !== undefined && { statusVersion: saved.statusVersion }) }, requester);
    } catch (err) {
      if (err instanceof AppError && err.errorCode === 'STALE_ORDER') throw new AppError(STALE_REASON, 409, 'STALE_ORDER');
      throw err;
    }
    return { updated: true, orderId: input.orderId, changed: plan.changed, status: plan.status };
  },
}));

const orderAssignInput = z.object({
  orderId: idField,
  customerRepId: idField.optional(),
  deliveryAgentId: idField.optional(),
  // The owner confirmed a delivery agent who is blocked for unpaid cash.
  confirmBlocked: z.boolean().optional(),
});

const needsTarget = (input: z.infer<typeof orderAssignInput>) => {
  if (input.customerRepId === undefined && input.deliveryAgentId === undefined) throw new AppError('Send customerRepId, deliveryAgentId or both.', 400);
};

registerToolDef(defineTool({
  name: 'order_assign',
  description: 'Assign an order to a call rep (customerRepId, a user with the sales_rep role) and/or a delivery agent (deliveryAgentId, a user with the delivery_agent role). The delivery agent must be available and not blocked for unpaid cash (confirmBlocked: true overrides the block). The delivery agent of a closed order (delivered, returned, cancelled) cannot change. Writes an order-history row and notifies the assignee, as in the app. Idempotent: assigning the person already on the order changes nothing.',
  input: orderAssignInput,
  kind: 'write',
  preview: async (input, ctx) => {
    needsTarget(input);
    const plan = await orderService.previewAssign(input.orderId, input, requesterOf(ctx));
    const parts: string[] = [];
    if (plan.next.customerRep) {
      parts.push(plan.before.customerRep?.id === plan.next.customerRep.id
        ? `call rep ${plan.next.customerRep.name} (already assigned)`
        : `call rep ${plan.next.customerRep.name}${plan.before.customerRep ? ` (was ${plan.before.customerRep.name})` : ''}`);
    }
    if (plan.next.deliveryAgent) {
      parts.push(plan.before.deliveryAgent?.id === plan.next.deliveryAgent.id
        ? `delivery agent ${plan.next.deliveryAgent.name} (already assigned)`
        : `delivery agent ${plan.next.deliveryAgent.name}${plan.before.deliveryAgent ? ` (was ${plan.before.deliveryAgent.name})` : ''}`);
    }
    return {
      summary: `Assign order ${input.orderId} to ${parts.join(' and ')}.`,
      before: plan.before,
      after: {
        customerRep: plan.next.customerRep ?? plan.before.customerRep,
        deliveryAgent: plan.next.deliveryAgent ?? plan.before.deliveryAgent,
      },
    };
  },
  staleKey: async (input) => {
    const existing = await orderService.findForStatusUpdate(input.orderId);
    if (!existing) throw new AppError(`Order ${input.orderId} not found`, 404);
    return { status: existing.status, customerRepId: existing.customerRepId, deliveryAgentId: existing.deliveryAgentId };
  },
  handler: async (input, ctx, trace) => {
    needsTarget(input);
    const requester = requesterOf(ctx);
    // Every check of both assignments first, so a bad agent cannot leave the rep half assigned.
    const plan = await orderService.previewAssign(input.orderId, input, requester);
    trace.resourceId = String(input.orderId);
    trace.before = plan.before;
    const repChange = plan.next.customerRep && plan.next.customerRep.id !== plan.before.customerRep?.id;
    const agentChange = plan.next.deliveryAgent && plan.next.deliveryAgent.id !== plan.before.deliveryAgent?.id;
    // From a confirm: each write applies only while the order still has the status and holder it had at the proposal (STALE_ORDER if not).
    const saved = ctx.confirmedStaleKey as { status?: OrderStatus; customerRepId?: number | null; deliveryAgentId?: number | null } | null | undefined;
    const expectFor = (holderId: number | null | undefined) => (saved?.status && holderId !== undefined ? { status: saved.status, holderId } : undefined);
    try {
      if (saved && (repChange || agentChange)) {
        // Both expectations are checked before any write, so a stale agent cannot leave the rep half assigned. The writes below re-check atomically.
        const now = await orderService.findForStatusUpdate(input.orderId);
        if (!now || now.status !== saved.status || (repChange && now.customerRepId !== saved.customerRepId) || (agentChange && now.deliveryAgentId !== saved.deliveryAgentId)) {
          throw new AppError(STALE_REASON, 409, 'STALE_ORDER');
        }
      }
      if (repChange) await orderService.assignCustomerRep(input.orderId, plan.next.customerRep!.id, requester, expectFor(saved?.customerRepId));
      if (agentChange) await orderService.assignDeliveryAgent(input.orderId, plan.next.deliveryAgent!.id, requester, input.confirmBlocked === true, expectFor(saved?.deliveryAgentId));
    } catch (err) {
      if (err instanceof AppError && err.errorCode === 'STALE_ORDER') throw new AppError(STALE_REASON, 409, 'STALE_ORDER');
      throw err;
    }
    const after = {
      customerRep: plan.next.customerRep ?? plan.before.customerRep,
      deliveryAgent: plan.next.deliveryAgent ?? plan.before.deliveryAgent,
    };
    trace.after = after;
    // A new delivery agent moves the agent dashboard counts, as in the order controller
    if (agentChange) clearCache('/api/analytics');
    return { assigned: Boolean(repChange || agentChange), orderId: input.orderId, ...after, ...(repChange || agentChange ? {} : { message: 'Already assigned; no change made.' }) };
  },
}));
