import crypto from 'crypto';
import { resolveTenantId, runInTenant, withoutTenant } from '../utils/tenantContext';
import prisma from '../utils/prisma';
import logger from '../utils/logger';
import { escapeHtml } from '../utils/sanitizer';
import { getBackendUrl } from '../utils/url';
import { sendEmail } from './emailService';
import { htmlToText } from './email/layout';
import { getStoreIdentity, wrapBuyerEmail } from './email/storeEmail';
import { whatsappService } from './whatsappService';

export const digitalDeliveryService = {
  /**
   * Generate a secure download token for an order.
   */
  async generateDownloadToken(orderId: number, preloadedOrder?: any): Promise<string> {
    const order = preloadedOrder || await prisma.order.findUnique({
      where: { id: orderId },
      include: { orderItems: { include: { product: true } } },
    });

    if (!order) throw new Error(`Order ${orderId} not found`);

    // Get expiry from the first digital product (or default 72 hours)
    const digitalProduct = order.orderItems.find(
      (item: any) => item.product.productType === 'digital'
    )?.product;
    const expiryHours = digitalProduct?.downloadLinkExpiryHours ?? 72;

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000);

    await prisma.downloadToken.create({
      data: {
        tenantId: resolveTenantId(order.tenantId),
        orderId,
        token,
        expiresAt,
        maxDownloads: digitalProduct?.maxDownloads ?? 5,
      },
    });

    logger.info('Download token generated', { orderId, expiresAt, expiryHours });
    return token;
  },

  /**
   * Validate a download token and return the file URL if valid.
   * `null` = no such token (404). `{ gone: true }` = the token exists but is expired,
   * revoked or used up (410).
   */
  async validateAndGetDownloadUrl(token: string): Promise<{ fileUrl: string; productName: string } | { gone: true } | null> {
    // The token is global: find its tenant first (minimal lookup), then run the rest scoped to it.
    const tokenRow = await withoutTenant('download-token', () =>
      prisma.downloadToken.findUnique({ where: { token }, select: { tenantId: true } })
    );
    if (!tokenRow) {
      logger.warn('Download token not found', { token: token.substring(0, 8) + '...' });
      return null;
    }
    return runInTenant(tokenRow.tenantId, () => this.consumeDownloadToken(token, tokenRow.tenantId));
  },

  async consumeDownloadToken(token: string, tenantId: string): Promise<{ fileUrl: string; productName: string } | { gone: true } | null> {
    // Atomic check-and-increment: prevents TOCTOU race condition where concurrent
    // requests could exceed maxDownloads. Uses raw SQL because Prisma updateMany
    // doesn't support comparing two columns in a WHERE clause. Raw SQL bypasses the
    // tenant extension, so the tenant is part of the WHERE clause.
    const updated: { id: number; orderId: number }[] = await prisma.$queryRaw`
      UPDATE "download_tokens"
      SET "download_count" = "download_count" + 1
      WHERE "token" = ${token}
        AND "tenant_id" = ${tenantId}
        AND "is_revoked" = false
        AND "expires_at" > NOW()
        AND "download_count" < "max_downloads"
      RETURNING "id", "order_id" AS "orderId"
    `;

    if (!updated || updated.length === 0) {
      logger.warn('Download token expired, revoked, or limit reached', { token: token.substring(0, 8) + '...' });
      return { gone: true };
    }

    const { orderId } = updated[0];

    // Fetch the order with digital product info
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { orderItems: { include: { product: true } } },
    });

    if (!order) {
      logger.error('Order not found for download token', { orderId });
      return null;
    }

    // Find the digital product's file URL
    const digitalItem = order.orderItems.find(
      (item: any) => item.product.productType === 'digital' && item.product.digitalFileUrl
    );

    if (!digitalItem?.product.digitalFileUrl) {
      logger.error('No digital file URL found for order', { orderId });
      return null;
    }

    return {
      fileUrl: digitalItem.product.digitalFileUrl,
      productName: digitalItem.product.name,
    };
  },

  /**
   * Send download links via email and WhatsApp.
   */
  async sendDownloadLinks(orderId: number, token: string, preloadedOrder?: any): Promise<void> {
    const order = preloadedOrder || await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: true,
        orderItems: { include: { product: true } },
      },
    });

    if (!order) throw new Error(`Order ${orderId} not found`);

    const digitalProduct = order.orderItems.find(
      (item: any) => item.product.productType === 'digital'
    )?.product;

    if (!digitalProduct) throw new Error(`No digital product in order ${orderId}`);

    const downloadUrl = `${getBackendUrl()}/api/public/download/${token}`;
    const expiryHours = digitalProduct.downloadLinkExpiryHours ?? 72;
    const maxDownloads = digitalProduct.maxDownloads ?? 5;
    const productName = digitalProduct.name;

    // Send via email
    if (order.customer.email) {
      try {
        await sendDigitalProductEmail(
          order.customer.email,
          order.customer.firstName,
          productName,
          downloadUrl,
          expiryHours,
          maxDownloads,
        );
        logger.info('Digital product email sent', { orderId, email: order.customer.email.replace(/(.{2}).*(@.*)/, '$1***$2') });
      } catch (error: any) {
        logger.error('Failed to send digital product email', { orderId, error: error.message });
      }
    }

    // Send via WhatsApp
    try {
      const message = `Thank you for your purchase of ${productName}! 🎉\n\nHere is your download link:\n${downloadUrl}\n\nThis link expires in ${expiryHours} hours and can be used up to ${maxDownloads} times.`;

      const result = await whatsappService.sendText({
        to: order.customer.phoneNumber,
        body: message,
        orderId: order.id,
        customerId: order.customerId,
      });
      if (result.sent) {
        logger.info('Digital product WhatsApp sent', { orderId, phone: order.customer.phoneNumber });
      } else {
        // Log stays pending (not 'sent'), so hasBeenDelivered() keeps this delivery retryable like a provider error.
        logger.warn('Digital product WhatsApp not sent: WhatsApp is not set up', { orderId, customerId: order.customerId });
      }
    } catch (error: any) {
      logger.error('Failed to send digital product WhatsApp', { orderId, error: error.message });
    }
  },

  /**
   * Idempotency guard (C4): has this order's digital product already been delivered?
   * True if a `sent` digital-delivery MessageLog exists OR a still-live (non-revoked,
   * unexpired) DownloadToken exists for the order. Callers skip re-delivery when true,
   * so Paystack inline delivery and the COD status_change path can't double-send.
   */
  async hasBeenDelivered(orderId: number): Promise<boolean> {
    const sentLog = await prisma.messageLog.findFirst({
      where: { orderId, templateName: 'digital_delivery', status: 'sent' },
      select: { id: true },
    });
    if (sentLog) return true;

    const liveToken = await prisma.downloadToken.findFirst({
      where: { orderId, isRevoked: false, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return liveToken !== null;
  },

  /**
   * Revoke all download tokens for an order.
   */
  async revokeDownloadTokens(orderId: number): Promise<void> {
    await prisma.downloadToken.updateMany({
      where: { orderId, isRevoked: false },
      data: { isRevoked: true },
    });
    logger.info('Download tokens revoked', { orderId });
  },

  /**
   * Resend download links — generates new token and sends again.
   */
  async resendDownloadLinks(orderId: number): Promise<void> {
    const token = await this.generateDownloadToken(orderId);
    await this.sendDownloadLinks(orderId, token);
    logger.info('Download links resent', { orderId });
  },
};

/**
 * Send the email with the digital product download link. A store with no email provider of its own gets it in the
 * store layout; a store with its own provider gets the same content with no frame.
 */
async function sendDigitalProductEmail(
  email: string,
  firstName: string,
  productName: string,
  downloadUrl: string,
  expiryHours: number,
  maxDownloads: number = 5,
): Promise<void> {
  const store = await getStoreIdentity();
  const storeName = store.name || 'The team';
  const content = `<h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:#14151f;font-weight:700;">Your download is ready</h1>
        <p style="margin:0 0 14px;">Hi ${escapeHtml(firstName)},</p>
        <p style="margin:0 0 24px;">Thank you for buying <b>${escapeHtml(productName)}</b>. Click the button to download it.</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:#5266eb;border-radius:10px;">
          <a href="${escapeHtml(downloadUrl)}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">Download now</a>
        </td></tr></table>
        <p style="margin:24px 0 0;font-size:13px;color:#737484;">This link expires in ${expiryHours} hours. You can download the file up to ${maxDownloads} times.</p>
        <p style="margin:12px 0 0;font-size:13px;color:#737484;">Button not working? Copy this link into your browser:<br><a href="${escapeHtml(downloadUrl)}" style="color:#5266eb;word-break:break-all;">${escapeHtml(downloadUrl)}</a></p>
        <hr style="border:none;border-top:1px solid #e4e6ee;margin:28px 0 20px;">
        <p style="margin:0;">Thanks,<br><b>${escapeHtml(storeName)}</b></p>`;

  const framed = await wrapBuyerEmail(content, { relation: 'bought' });
  const html = framed?.html
    ?? `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;font-size:15px;line-height:1.6;color:#272735;">${content}</div>`;
  await sendEmail({
    to: email,
    subject: `Your download is ready: ${productName}`,
    html,
    text: framed?.text ?? htmlToText(content),
  });
}
