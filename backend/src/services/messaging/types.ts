import { MessageChannel, MessageStatus } from '@prisma/client';
import type { MessageContact, MessageLocation, MessageMedia, SendKind } from './media';

/** The part of an Express request a provider adapter reads. */
export interface CallbackRequest {
  body?: any;
  headers?: Record<string, any>;
  query?: Record<string, any>;
}

export interface TemplateSend {
  name: string;
  languageCode?: string;
  bodyParams?: string[];
  headerParams?: string[];
  buttonPayloads?: string[];
}

/** A file to send. Held in memory only. */
export interface OutboundMedia {
  /** Absent = a photo. */
  kind?: SendKind;
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

/** A file asked from the provider by its media id. `gone` = it will never come back. */
export type MediaFetch =
  | { ok: true; body: ReadableStream<Uint8Array>; mimeType: string; length: number | null }
  | { ok: false; gone: boolean; reason: string };

/** What a provider adapter gets. The phone is already formatted for the channel. */
export interface ProviderSendInput {
  tenantId: string | null;
  to: string;
  body?: string;
  template?: TemplateSend;
  /** WhatsApp only: a photo, video or document; `body` is its caption. */
  media?: OutboundMedia;
  // Email only
  subject?: string;
  /** Full From header; overrides the sender identity the adapter builds. */
  from?: string;
  headers?: Record<string, string>;
  /** Plain-text alternative to the HTML body. */
  text?: string;
  /** Display name in the From header, instead of the store name (system emails use "CodAdmin"). The address is unchanged. */
  senderName?: string;
  /** Reply-To header; overrides the store owner address the adapter picks. */
  replyTo?: string;
  /** 'platform' = CodAdmin's own sender; 'tenant' = the tenant's own provider. Default 'tenant'. */
  sendAs?: 'platform' | 'tenant';
}

export interface ProviderSendResult {
  providerMessageId?: string;
  accepted: boolean;
  error?: string;
  /** Id of the uploaded file, also when the send after the upload failed. */
  mediaId?: string;
  /** The provider that really sent (email picks resend, smtp or sendgrid per tenant). */
  provider?: string;
}

/** One delivery event from a provider callback. */
export interface ParsedStatus {
  providerMessageId: string;
  status: MessageStatus;
  occurredAt: Date;
  /** The provider's own status word */
  providerStatus?: string;
  /** Short readable text, mapped from the provider's failure code */
  failureReason?: string;
  payload?: unknown;
}

export interface ParsedInbound {
  providerMessageId?: string;
  from: string;
  type: string;
  text: string;
  buttonPayload?: string | null;
  /** Id of the outbound message this answers */
  contextMessageId?: string | null;
  /** A photo, sticker, video, audio or document. */
  media?: MessageMedia;
  /** Shown with the file only. Never read as a command, so it is not in `text`. */
  caption?: string;
  location?: MessageLocation;
  contacts?: MessageContact[];
  /** The marker Meta sends before the items of an album. It is not a message of its own. */
  albumMarker?: boolean;
  /** A reaction to the message `messageId`; `emoji` null = removed. */
  reaction?: { messageId: string; emoji: string | null };
  occurredAt: Date;
  raw: unknown;
}

export interface MessagingProvider {
  channel: MessageChannel;
  /** Stored on MessageLog.provider: arkesel | whatsapp_cloud | resend | smtp */
  name: string;
  isEnabled(tenantId: string | null, opts?: { sendAs?: 'platform' | 'tenant' }): Promise<boolean>;
  /** Never throws: a refusal comes back as accepted: false with an error text. */
  send(input: ProviderSendInput): Promise<ProviderSendResult>;
  parseStatusCallback(req: CallbackRequest): ParsedStatus[];
  parseInbound?(req: CallbackRequest): ParsedInbound[];
  fetchMedia?(mediaId: string, opts?: { capture?: boolean }): Promise<MediaFetch>;
}
