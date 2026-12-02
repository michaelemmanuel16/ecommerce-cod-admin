import { Prisma } from '@prisma/client';
import { getTenantId, resolveTenantId, runInTenant } from '../utils/tenantContext';
import { findReferenceOwner } from './tenantLookupService';
import prisma from '../utils/prisma';
import logger from '../utils/logger';
import { getPaymentProvider, normalizeMethod } from './payments';
import { digitalDeliveryService } from './digitalDeliveryService';
import { transitionOrder } from './orderStateMachine';
import { openFindingOnce } from './findingService';
import { emitPaymentSettled } from './payments/settlementHooks';
import { metaCapiService } from './metaCapiService';
import { emitOrderCreatedEvent } from '../utils/appEvents';
import { notifyOwnerNewOrder } from './notificationService';
import { emitOrderCreated } from '../sockets';
import { getSocketInstance } from '../utils/socketInstance';
import * as Money from '../utils/money';
import { cleanText, deliveryAddressOf } from '../utils/checkoutLocation';
import { buildAttribution, type AttributionInput } from '../utils/attribution';
import { writeCapiEventRows } from './metaCapiEventRows';

export type SettlementStatus = 'success' | 'failed' | 'pending' | 'not_found';

/** What the public verify page needs of an order; the full row when the caller did not ask for the narrow read. */
export interface SettledOrder {
  id: number;
  orderType?: string | null;
  currency?: string | null;
  customer?: { email: string | null } | null;
}

export interface SettlementResult {
  status: SettlementStatus;
  /** The tenant that owns the reference (absent when it is unknown to every tenant). */
  tenantId?: string;
  order?: SettledOrder | null;
}

export interface SettleOptions {
  webhookTenantId?: string;
  /** The public callback page: read the order narrowly, and do not ask the provider again inside this many ms of the last check. */
  publicRead?: { minRecheckMs: number };
}

/**
 * Settle an online payment by reference (any provider in the registry).
 *
 * Deferred-creation model: an online checkout never creates an Order up front —
 * it stores a {@link PendingCheckout} snapshot keyed by the provider reference.
 * This function is the ONLY place that turns a confirmed payment into a real
 * Order (status `confirmed`, paymentStatus `paid`/`deposited`). It is called from
 * both the webhook (`charge.success`) and the callback verify, so an order is
 * created exactly once whichever path arrives first — abandoned or failed
 * payments produce no Order at all.
 *
 * Idempotency: the PendingCheckout row is the claim token. The first caller to
 * delete it wins and creates the Order; a concurrent caller gets P2025 and
 * returns the already-created Order.
 *
 * @param reference  the provider's transaction reference
 * @param opts.webhookTenantId  when called from a per-tenant webhook, the tenant
 *   that owns the webhook URL — must match the pending checkout's tenant.
 */
export async function settlePayment(
  reference: string,
  opts: SettleOptions = {},
): Promise<SettlementResult> {
  // Settlement always runs scoped to one tenant: the webhook's tenant, the signed-in
  // caller's tenant, or (public verify, no context) the tenant that owns the
  // reference, found by a minimal unscoped lookup of the pending checkout / order.
  let tenantId = opts.webhookTenantId ?? getTenantId();
  if (!tenantId) {
    tenantId = await findReferenceOwner(reference);
    if (!tenantId) {
      return { status: 'not_found' };
    }
  }
  const result = await runInTenant(tenantId, () => settleInTenant(reference, opts));
  return { ...result, tenantId };
}

/** Keep the pending row for a human and open one `payment_unmatched` Finding for the reference. */
async function flagNeedsReview(reference: string, tenantId: string, paid: Money.Money): Promise<void> {
  await prisma.pendingCheckout.updateMany({ where: { reference }, data: { status: 'needs_review', lastCheckedAt: new Date() } });
  await openFindingOnce({
    tenantId,
    type: 'payment_unmatched',
    subjectType: 'pending_checkout',
    subjectId: reference,
    amount: paid,
    note: `Payment received but no order was created. Reference ${reference}.`,
  }, { includeClosed: true });
}

async function settleInTenant(
  reference: string,
  opts: SettleOptions,
): Promise<SettlementResult> {
  // Reference lookups are scoped to the webhook's tenant when we have one, so a
  // cross-account reference collision can never resolve another tenant's order.
  const orderWhere: Prisma.OrderWhereInput = {
    paymentReference: reference,
    ...(opts.webhookTenantId ? { tenantId: opts.webhookTenantId } : {}),
  };

  // Fast path: already settled (also the loser-of-race path).
  const existing = opts.publicRead
    ? await prisma.order.findFirst({ where: orderWhere, select: { id: true, orderType: true, currency: true, customer: { select: { email: true } } } })
    : await prisma.order.findFirst({ where: orderWhere, include: { customer: true, orderItems: { include: { product: true } } } });
  if (existing) {
    return { status: 'success', order: existing };
  }

  const pending = await prisma.pendingCheckout.findUnique({ where: { reference } });
  if (!pending) {
    return { status: 'not_found' };
  }

  // Anti-cross-tenant: a webhook routed through tenant A's URL must not settle a
  // checkout that belongs to tenant B.
  if (opts.webhookTenantId && pending.tenantId !== opts.webhookTenantId) {
    logger.warn('Paystack settlement tenant mismatch — ignoring', {
      reference,
      webhookTenantId: opts.webhookTenantId,
      pendingTenantId: pending.tenantId,
    });
    return { status: 'not_found' };
  }

  // The callback page polls: a row the provider answered a moment ago is not asked again (the sweep and the webhook still ask).
  if (opts.publicRead && pending.lastCheckedAt && Date.now() - pending.lastCheckedAt.getTime() < opts.publicRead.minRecheckMs) {
    return { status: pending.status === 'failed' ? 'failed' : 'pending' };
  }

  // Verify with the provider that holds this payment, using the tenant's keys.
  const provider = getPaymentProvider(pending.provider);
  const verification = await provider.verify(pending.tenantId, reference);
  if (verification.status !== 'success') {
    logger.info('Payment not successful — no order created', {
      reference,
      provider: provider.id,
      tenantId: pending.tenantId,
      status: verification.status,
    });
    // initiated | pending | failed | expired (F-404); lastCheckedAt on every check.
    const failed = verification.status === 'failed';
    const nextStatus = failed ? 'failed' : verification.status === 'abandoned' ? 'expired' : 'pending';
    await prisma.pendingCheckout.updateMany({ where: { reference }, data: { status: nextStatus, lastCheckedAt: new Date() } });
    return { status: failed ? 'failed' : 'pending' };
  }

  // Money was taken but no order can be made: the row stays as needs_review and the owner gets a Finding (F-404).
  const paid = verification.amount;
  const refuse = async (reason: string, details: Record<string, unknown>): Promise<SettlementResult> => {
    logger.warn(`${reason} — not creating order`, { reference, provider: provider.id, ...details });
    await flagNeedsReview(reference, pending.tenantId, paid);
    return { status: 'failed' };
  };

  // SECURITY: the provider must have charged in the currency we asked for, and the amount must cover the
  // expected charge (deposit portion or full total). Stops an underpaid/tampered initialize from fulfilling —
  // digital products auto-deliver. Minor against minor: the stored charge and the provider's figure use the provider's own unit.
  if (verification.currency !== pending.currency) {
    return refuse('Payment currency mismatch', { paidCurrency: verification.currency, expectedCurrency: pending.currency });
  }
  if (verification.amountMinor < pending.paystackChargeMinor) {
    return refuse('Payment underpayment', { paidMinor: verification.amountMinor, expectedMinor: pending.paystackChargeMinor });
  }

  // Every product on the snapshot must still exist, or the order insert fails after the claim and the payment is lost.
  const productIds = [...new Set((pending.orderItems as Array<{ productId: number }>).map((item) => item.productId))];
  if (productIds.length > 0 && (await prisma.product.count({ where: { id: { in: productIds } } })) !== productIds.length) {
    return refuse('Payment for a missing product', { productIds });
  }

  // Atomic claim — only one caller deletes the pending row and creates the order.
  try {
    await prisma.pendingCheckout.delete({ where: { reference } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
      const winner = await prisma.order.findFirst({
        where: orderWhere,
        include: { customer: true, orderItems: { include: { product: true } } },
      });
      return winner ? { status: 'success', order: winner } : { status: 'pending' };
    }
    throw err;
  }

  // Order money is in major units (F-405); the adapter already converted the provider's amounts.
  const providerFee = verification.fee;
  const paidAt = verification.paidAt ?? new Date();
  // Pending rows saved before the neutral names shipped still say paystack_*; the order gets the neutral name.
  const method = normalizeMethod(pending.paymentMethod) ?? 'online_full';
  const isDeposit = method === 'online_deposit';
  const formData = pending.formData as Record<string, any>;

  const order = await prisma.order.create({
    data: {
      customerId: pending.customerId,
      status: 'confirmed',
      paymentStatus: isDeposit ? 'deposited' : 'paid',
      orderType: pending.orderType,
      paymentMethod: method,
      subtotal: pending.subtotal,
      shippingCost: pending.shippingCost,
      discount: pending.discount,
      totalAmount: pending.totalAmount,
      codAmount: pending.codAmount,
      balanceDue: pending.balanceDue,
      depositPaid: paid,
      paymentReference: reference,
      paymentProvider: provider.id,
      deliveryAddress: deliveryAddressOf(formData.address, formData.landmark),
      deliveryState: formData.state || null,
      deliveryArea: cleanText(formData.town, 100) || null,
      notes: formData.notes || null,
      source: 'checkout_form',
      tenantId: pending.tenantId,
      // fbp / fbc: the click ids captured at checkout (the Paystack Purchase CAPI event uses them, see metaCapiService).
      // M8b: ad data captured at checkout (utm_*, page URL, fbclid) plus the buyer's IP and user agent.
      ...buildAttribution({
        ...((pending.attribution as AttributionInput | null) ?? {}),
        fbp: pending.fbp,
        fbc: pending.fbc,
        clientIp: pending.ipAddress,
        clientUserAgent: pending.userAgent,
      }, { now: new Date(), hasPhone: true }),
      orderItems: { create: pending.orderItems as Prisma.OrderItemCreateManyOrderInput[] },
    },
    include: { customer: true, orderItems: { include: { product: true } } },
  });

  // Form submission, customer totals, transaction + history — the records the
  // COD path writes at creation, written here now that payment is confirmed.
  await prisma.formSubmission.create({
    data: {
      tenantId: resolveTenantId(pending.tenantId),
      formId: pending.formId,
      orderId: order.id,
      formData: pending.formData ?? Prisma.JsonNull,
      selectedPackage: pending.selectedPackage ?? Prisma.JsonNull,
      selectedUpsells: pending.selectedUpsells ?? Prisma.JsonNull,
      totalAmount: pending.totalAmount,
      ipAddress: pending.ipAddress,
      userAgent: pending.userAgent,
    },
  });

  await prisma.customer.update({
    where: { id: pending.customerId },
    data: {
      totalOrders: { increment: 1 },
      totalSpent: { increment: pending.totalAmount },
    },
  });

  await prisma.$transaction(async (tx) => {
    await tx.transaction.create({
      data: {
        orderId: order.id,
        type: 'payment',
        amount: paid,
        paymentMethod: provider.id,
        provider: provider.id,
        channel: verification.channel,
        currency: verification.currency,
        // No fee from the provider: 0 and feeUnknown, so profit is not shown as better than it is (F-406).
        feeAmount: providerFee,
        feeUnknown: !verification.feeKnown,
        providerReference: reference,
        paidAt,
        status: 'paid',
        reference,
        metadata: {
          currency: verification.currency,
          fees: Money.toApi(providerFee),
        },
      },
    });

    await tx.orderHistory.create({
      data: {
        tenantId: resolveTenantId(order.tenantId),
        orderId: order.id,
        status: 'confirmed',
        notes: `Payment confirmed via ${provider.displayName} (ref: ${reference})`,
      },
    });

    // M8b: an order that starts confirmed gets its Meta CAPI OrderConfirmed row here (new orders only).
    await writeCapiEventRows(tx, order, 'OrderConfirmed', new Date());
  });

  logger.info('Payment settled — order created', {
    tenantId: pending.tenantId,
    orderId: order.id,
    reference,
    amount: Money.toApi(paid),
  });

  // Tell subscribers (the ledger poster) the payment is settled. After the commit; never awaited, never throws into settlement (F-406).
  void emitPaymentSettled({
    tenantId: pending.tenantId,
    orderId: order.id,
    provider: provider.id,
    reference,
    currency: verification.currency,
    amount: paid,
    fee: providerFee,
    feeUnknown: !verification.feeKnown,
    channel: verification.channel,
    paidAt,
    orderType: order.orderType,
    method,
  });

  // Workflows + realtime, now that the order exists.
  emitOrderCreatedEvent(order, { triggerSource: 'payment' });
  await notifyOwnerNewOrder(order);
  emitOrderCreated(getSocketInstance() as any, order);

  // Server-side Meta Purchase event (best-effort, idempotent via capiEventFired).
  metaCapiService.fireCapiPurchaseEvent(order.id).catch((err) => {
    logger.error('Failed to fire Meta CAPI event for settled online order', {
      orderId: order.id,
      error: err?.message,
    });
  });

  // Digital fulfilment.
  if (order.orderType === 'digital') {
    try {
      const token = await digitalDeliveryService.generateDownloadToken(order.id, order);
      await digitalDeliveryService.sendDownloadLinks(order.id, token, order);
      // deliveryDate is the revenue date (F-901): the settle time (COD-9).
      await transitionOrder(order.id, 'digital_delivered', { kind: 'system' }, {
        note: 'Download link sent to customer',
        deliveryDate: new Date(),
      });
      order.status = 'digital_delivered';
    } catch (err: any) {
      logger.error('Digital delivery failed after payment — manual resend required', {
        orderId: order.id,
        reference,
        error: err.message,
      });
      try {
        await prisma.order.update({
          where: { id: order.id },
          data: {
            notes: `DELIVERY FAILED: Digital delivery failed after payment (ref: ${reference}): ${err.message}. Manual intervention required.`,
          },
        });
        await prisma.orderHistory.create({
          data: {
            tenantId: resolveTenantId(order.tenantId),
            orderId: order.id,
            status: 'confirmed',
            notes: `Automatic digital delivery failed: ${err.message}. Customer was charged. Manual resend required.`,
          },
        });
      } catch (flagErr: any) {
        logger.error('Failed to flag digital delivery failure on order', {
          orderId: order.id,
          error: flagErr.message,
        });
      }
    }
  }

  // `order` already carries the create-time include; the digital branch updated
  // its status in memory, so no extra round-trip is needed to return final state.
  return { status: 'success', order };
}
