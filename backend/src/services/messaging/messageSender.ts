import { MessageChannel, MessageDirection, MessageStatus, Prisma } from '@prisma/client';
import prisma, { prismaBase } from '../../utils/prisma';
import logger from '../../utils/logger';
import { getTenantId, runInTenant } from '../../utils/tenantContext';
import { getProvider } from './providers';
import { messageStatus } from './messageStatus';
import { OutboundMedia, ProviderSendResult, TemplateSend } from './types';
import { MessageMedia } from './media';
import { pushConversationUpdate } from './conversationRealtime';
import { isOptedOut } from './optOutService';
import { assertTemplateNameSendable } from './templateService';

export interface SendMessageInput {
  tenantId: string | null;
  channel: MessageChannel;
  /** Already formatted for the channel */
  to: string;
  body?: string;
  template?: TemplateSend;
  /** WhatsApp only: a photo, video or document; `body` is its caption. */
  media?: OutboundMedia;
  /** What the log keeps instead of `body` (a text with a secret link, or the readable form of a template). */
  logBody?: string;
  /** Log label: the WhatsApp template name, the email template name */
  templateName?: string;
  orderId?: number | null;
  customerId?: number | null;
  campaignId?: number | null;
  conversationId?: number | null;
  inReplyToId?: number | null;
  fallbackOfId?: number | null;
  retryOfId?: number | null;
  metadata?: Prisma.InputJsonValue;
  // Email only
  subject?: string;
  headers?: Record<string, string>;
  /** Plain-text alternative to the HTML body. */
  text?: string;
  sendAs?: 'platform' | 'tenant';
  /**
   * Set ONLY by replyToConversation, after its own 24 hour window and opt-out check. Every other send, a retry or a
   * resend included (they copy conversationId from the old row), runs the opt-out check here.
   */
  optOutCheckedByCaller?: boolean;
  /** Write a `skipped` row with this reason and send nothing (an opted-out customer). */
  skipReason?: string;
}

export interface SendMessageResult {
  messageLogId: number;
  status: MessageStatus;
  providerMessageId?: string;
  /** True when the provider accepted the message */
  sent: boolean;
  skipped: boolean;
  error?: string;
}

/** A failed send throws, as before, with the row id on the error so a caller can link a fallback to it. */
export function throwIfFailed(result: SendMessageResult): void {
  if (result.status === 'failed') {
    const error: any = new Error(result.error || 'Send failed');
    error.messageLogId = result.messageLogId;
    throw error;
  }
}

/**
 * Runs inside the short transaction that inserts the log row, before the insert. It may take a lock and check a gate;
 * a throw means nothing is inserted and nothing is sent. The provider is called only after the commit.
 */
export type SendGate = (tx: Prisma.TransactionClient) => Promise<void>;

async function run(input: SendMessageInput, gate?: SendGate): Promise<SendMessageResult> {
  // A WhatsApp template that is pending, rejected or paused cannot be sent (409)
  if (input.tenantId && input.channel === MessageChannel.whatsapp && input.template) {
    await assertTemplateNameSendable(input.tenantId, input.template.name, input.template.languageCode);
  }
  const provider = getProvider(input.channel);
  const base = {
    tenantId: input.tenantId ?? undefined,
    orderId: input.orderId ?? undefined,
    customerId: input.customerId ?? undefined,
    campaignId: input.campaignId ?? undefined,
    conversationId: input.conversationId ?? undefined,
    inReplyToId: input.inReplyToId ?? undefined,
    fallbackOfId: input.fallbackOfId ?? undefined,
    retryOfId: input.retryOfId ?? undefined,
    channel: input.channel,
    direction: MessageDirection.outbound,
    templateName: input.templateName ?? input.template?.name,
    messageBody: input.logBody ?? input.body ?? '',
    provider: provider.name,
  };

  // Skipped: asked to skip, or the provider is off or not set up. A row is written and nothing throws.
  let skipReason = input.skipReason;
  let skipError: string | undefined;
  // An opted-out number or customer gets nothing, found by phone as well as by customer. A conversation reply is the exception:
  // it has its own check, which lets a customer who wrote in the last 24 hours be answered.
  if (!skipReason && input.tenantId && !input.optOutCheckedByCaller) {
    if (await isOptedOut(input.tenantId, input.channel, input.to, input.customerId)) {
      skipReason = 'opted_out';
      skipError = 'opted_out';
    }
  }
  if (!skipReason) {
    let enabled = false;
    try {
      enabled = await provider.isEnabled(input.tenantId, { sendAs: input.sendAs });
    } catch (error: any) {
      logger.warn('Could not check whether the messaging provider is enabled', { channel: input.channel, error: error.message });
    }
    if (!enabled) {
      skipReason = 'provider_disabled';
      skipError = 'provider_disabled';
      logger.warn('Messaging provider disabled or not set up — message logged as skipped', { channel: input.channel });
    }
  }
  // With a gate the insert runs on a short transaction of its own: the gate checks, the row is written, then commit
  const insert = (data: Prisma.MessageLogUncheckedCreateInput) => gate
    ? prismaBase.$transaction(async (tx) => {
      await gate(tx);
      return tx.messageLog.create({ data });
    })
    : prisma.messageLog.create({ data });

  // A file row carries the marker from the insert on, whatever happens to the send; the id comes after the upload
  const file = input.media;
  const media: MessageMedia | undefined = file
    ? { kind: file.kind ?? 'image', mimeType: file.mimeType, ...(file.kind === 'document' ? { filename: file.filename } : {}) }
    : undefined;
  const metadata = { ...(input.metadata as object | undefined), to: input.to, ...(media ? { media: { ...media } } : {}) };

  if (skipReason) {
    const row = await insert({
      ...base,
      status: MessageStatus.skipped,
      errorMessage: skipError,
      metadata: { ...metadata, reason: skipReason },
    });
    return { messageLogId: row.id, status: MessageStatus.skipped, sent: false, skipped: true, error: skipError };
  }

  const row = await insert({
    ...base,
    status: MessageStatus.pending,
    metadata,
  });

  let result: ProviderSendResult;
  try {
    result = await provider.send({
      tenantId: input.tenantId,
      to: input.to,
      body: input.body,
      template: input.template,
      media: input.media,
      subject: input.subject,
      headers: input.headers,
      text: input.text,
      sendAs: input.sendAs,
    });
  } catch (error: any) {
    result = { accepted: false, error: error?.message || 'Send failed' };
  }

  const providerName = result.provider;
  const withMediaId = media && result.mediaId ? { metadata: { ...metadata, media: { ...media, id: result.mediaId } } } : {};
  if (!result.accepted) {
    await prisma.messageLog.update({
      where: { id: row.id },
      data: {
        status: MessageStatus.failed,
        errorMessage: result.error?.substring(0, 500),
        ...withMediaId,
        ...(providerName ? { provider: providerName } : {}),
      },
    });
    logger.error('Message not sent', { channel: input.channel, messageLogId: row.id, error: result.error });
    return { messageLogId: row.id, status: MessageStatus.failed, sent: false, skipped: false, error: result.error };
  }

  await prisma.messageLog.update({
    where: { id: row.id },
    data: {
      status: MessageStatus.sent,
      sentAt: new Date(),
      providerMessageId: result.providerMessageId,
      ...withMediaId,
      ...(providerName ? { provider: providerName } : {}),
    },
  });
  logger.info('Message sent', { channel: input.channel, messageLogId: row.id, providerMessageId: result.providerMessageId });

  // A status callback can beat this update: apply what was held for this id
  if (result.providerMessageId) {
    try {
      await messageStatus.applyPending(result.providerMessageId, providerName ?? provider.name);
    } catch (error: any) {
      logger.error('Could not apply held status events', { messageLogId: row.id, error: error.message });
    }
  }

  return { messageLogId: row.id, status: MessageStatus.sent, providerMessageId: result.providerMessageId, sent: true, skipped: false };
}

/**
 * The one place an outbound message is sent: writes the MessageLog row, calls the
 * channel adapter, updates the row. A disabled provider writes a `skipped` row
 * (errorMessage `provider_disabled`) and never throws.
 */
/** The send, then the open screens of the thread are told (also of a failed or skipped row). */
async function runAndTell(input: SendMessageInput, gate?: SendGate): Promise<SendMessageResult> {
  const result = await run(input, gate);
  if (input.channel === MessageChannel.whatsapp && input.tenantId) {
    await pushConversationUpdate(input.tenantId, { conversationId: input.conversationId, phone: input.to });
  }
  return result;
}

export const messageSender = {
  send(input: SendMessageInput, gate?: SendGate): Promise<SendMessageResult> {
    const ambient = getTenantId();
    if (input.tenantId && ambient !== input.tenantId) {
      return runInTenant(input.tenantId, () => runAndTell(input, gate));
    }
    return runAndTell(input, gate);
  },
};

export default messageSender;
