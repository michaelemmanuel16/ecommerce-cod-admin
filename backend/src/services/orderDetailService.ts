import prisma from '../utils/prisma';
import { AppError } from '../middleware/errorHandler';
import { isManagerUp, Requester } from '../utils/authUtils';
import { hasPermission } from './permissionService';
import * as Money from '../utils/money';
import { formatOrderNumber } from '../utils/orderNumber';
import { withSoftDeleted } from '../utils/prismaExtensions';
import { actorOf, allowedTransitions, ownsOrder } from './orderStateMachine';
import orderFlagService from './orderFlagService';
import { paymentTagOf } from './orderPaymentTag';
import { buildTimeline, TimelineEdit } from './orderTimeline';
import { canReadDeliveryProof, signedProofPhotoUrl } from './deliveryProofService';
import { fullName } from '../utils/nameUtils';
import { resolveTenantId } from '../utils/tenantContext';

const userName = { select: { id: true, firstName: true, lastName: true } } as const;

/** A missing, deleted or out-of-scope order. Scope is checked first, so a rep or an agent who does not own the order always gets the generic 404 (a deleted order is not revealed). */
function assertVisible<T extends { deletedAt: Date | null; customerRepId: number | null; deliveryAgentId: number | null }>(
  order: T | null,
  requester: Requester,
): T {
  if (!order) throw new AppError('Order not found', 404);
  if (!ownsOrder(order, actorOf(requester))) throw new AppError('Order not found', 404);
  if (order.deletedAt) throw new AppError('This order was deleted.', 404);
  return order;
}

/** The source line of the drawer (F-321): where the order came from. A webhook order does not store which webhook sent it. */
function sourceLabelOf(source: string, formName?: string | null): string {
  if (source === 'checkout_form') return formName ? `Checkout form: ${formName}` : 'Checkout form';
  if (source === 'manual') return 'Manual';
  if (source === 'import' || source === 'bulk_import') return 'Import';
  if (source === 'webhook') return 'Webhook';
  return source.charAt(0).toUpperCase() + source.slice(1).replace(/_/g, ' ');
}

const metaIds = (m: unknown): number[] => {
  if (!m || typeof m !== 'object') return [];
  const r = m as Record<string, unknown>;
  return ['assignedRepId', 'assignedAgentId', 'agentId'].map((k) => r[k]).filter((v): v is number => typeof v === 'number');
};

export const orderDetailService = {
  /**
   * Order detail (F-321, F-323, F-300). The order row keeps the keys the old read-only page used; `items`, `history`,
   * `assignees`, `calls`, `messages`, `flags`, `transitions`, `payment`, `paymentTag`, `deliveryProof`, `sourceLabel` and `displayNumber` are added.
   * `messages` stays empty until the message log is wired to orders (M9).
   */
  async getDetail(orderId: number, requester: Requester) {
    const order = assertVisible(await withSoftDeleted(() => prisma.order.findFirst({ where: { id: orderId }, include: {
      customer: true,
      customerRep: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
      deliveryAgent: { select: { id: true, firstName: true, lastName: true, phoneNumber: true, role: true } },
      orderItems: { include: { product: true } },
      orderHistory: { orderBy: { createdAt: 'desc' } },
      delivery: true,
      transaction: true,
      agentCollection: { include: { agent: userName } },
      calls: { orderBy: { createdAt: 'desc' }, include: { salesRep: userName } },
      formSubmissions: { take: 1, orderBy: { createdAt: 'desc' }, include: { form: { select: { name: true } } } },
    } })), requester);

    const actor = actorOf(requester);
    const [canForce, canSeeCash, flags] = await Promise.all([
      hasPermission(requester, 'orders', 'force_status'),
      hasPermission(requester, 'financial', 'view'),
      orderFlagService.forOrders([orderId]),
    ]);

    const { agentCollection, calls, formSubmissions, ...row } = order;
    const deposit = Money.parse(order.depositPaid).gt(0)
      ? { paid: Money.toApi(order.depositPaid), due: Money.toApi(order.balanceDue) }
      : null;
    // "Cash held by" is a finance figure: it needs financial:view
    const cashHeldBy = !canSeeCash ? undefined
      : order.paymentStatus === 'reconciled' || agentCollection?.status === 'reconciled' ? 'Paid in'
      : agentCollection ? `${agentCollection.agent.firstName} ${agentCollection.agent.lastName}`.trim()
      : 'Nobody yet';
    // The proof photo the agent took on delivery: a signed link that expires, never the stored address.
    const canSeeProof = canReadDeliveryProof(requester, order);
    const proof = canSeeProof && order.delivery?.proofImageUrl ? order.delivery : null;

    return {
      ...row,
      // The stored photo address is a public storage link: it must never leave the server (deliveryProof gives a signed link).
      // proofData can hold the same link. A reader without proof access also gets no proof type or recipient.
      // An explicit list: a column added to the table later never reaches the response by itself.
      delivery: row.delivery && {
        id: row.delivery.id,
        orderId: row.delivery.orderId,
        agentId: row.delivery.agentId,
        scheduledTime: row.delivery.scheduledTime,
        actualDeliveryTime: row.delivery.actualDeliveryTime,
        notes: row.delivery.notes,
        deliveryAttempts: row.delivery.deliveryAttempts,
        createdAt: row.delivery.createdAt,
        updatedAt: row.delivery.updatedAt,
        proofImageUrl: null,
        proofData: null,
        proofType: canSeeProof ? row.delivery.proofType : null,
        recipientName: canSeeProof ? row.delivery.recipientName : null,
        recipientPhone: canSeeProof ? row.delivery.recipientPhone : null,
      },
      displayNumber: formatOrderNumber(order.id),
      sourceLabel: sourceLabelOf(order.source, formSubmissions[0]?.form.name),
      items: order.orderItems,
      history: order.orderHistory,
      assignees: { customerRep: order.customerRep, deliveryAgent: order.deliveryAgent },
      calls,
      messages: [] as unknown[],
      flags: flags.get(orderId) ?? [],
      transitions: { status: order.status, ...allowedTransitions(order, actor, { canForce }) },
      paymentTag: paymentTagOf(order),
      deliveryProof: proof ? {
        photoUrl: signedProofPhotoUrl({ id: proof.id, tenantId: resolveTenantId() }),
        deliveredBy: fullName(order.deliveryAgent) || null,
        time: proof.actualDeliveryTime ? proof.actualDeliveryTime.toISOString() : null,
      } : null,
      payment: {
        method: order.paymentMethod,
        status: order.paymentStatus,
        amount: Money.toApi(order.totalAmount),
        deposit,
        ...(canSeeCash && { cashHeldBy }),
      },
    };
  },

  /** Timeline (F-322): history rows, calls and edits of one order, oldest first, with a planned re-delivery last. */
  async getTimeline(orderId: number, requester: Requester) {
    const order = assertVisible(await withSoftDeleted(() => prisma.order.findFirst({ where: { id: orderId }, include: {
      orderHistory: { orderBy: { createdAt: 'asc' } },
      calls: { orderBy: { createdAt: 'asc' } },
    } })), requester);
    const audits = await prisma.auditLog.findMany({
      where: { resource: 'order', resourceId: String(orderId), action: 'update_order' },
      orderBy: { createdAt: 'asc' },
    });
    const edits: TimelineEdit[] = audits.map((a) => {
      const fields = (a.metadata as { fields?: unknown } | null)?.fields;
      return { createdAt: a.createdAt, userId: a.userId, fields: Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [] };
    });

    const ids = new Set<number>();
    const add = (id: number | null | undefined) => { if (id != null) ids.add(id); };
    add(order.createdById);
    order.orderHistory.forEach((h) => { add(h.changedBy); metaIds(h.metadata).forEach(add); });
    order.calls.forEach((c) => add(c.salesRepId));
    edits.forEach((e) => add(e.userId));
    const users = ids.size ? await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const names = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));

    const rows = buildTimeline({ order, history: order.orderHistory, calls: order.calls, edits, names });
    // An integration line ("Logiswift XPV7ITMPU · shipped") is for the owner roles; a rep or an agent sees the move, not its note
    if (isManagerUp(requester)) return rows;
    return rows
      .filter((r) => !(r.kind === 'note' && r.actor?.kind === 'partner'))
      .map((r) => (r.actor?.kind === 'partner' && r.note ? { ...r, note: null } : r));
  },
};

export default orderDetailService;
