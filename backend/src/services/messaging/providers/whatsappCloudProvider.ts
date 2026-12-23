import { MessageChannel, MessageStatus } from '@prisma/client';
import prisma from '../../../utils/prisma';
import logger from '../../../utils/logger';
import { decryptProviderSecrets, isProviderEnabled } from '../../../utils/providerCrypto';
import { getTenantId } from '../../../utils/tenantContext';
import { refreshTokenIfNeeded } from '../../whatsappTokenRefreshService';
import {
  CallbackRequest, MediaFetch, MessagingProvider, OutboundMedia, ParsedInbound, ParsedStatus, ProviderSendInput, ProviderSendResult,
} from '../types';
import { MessageContact, MessageLocation, noun, safeFilename } from '../media';
import { DAY_MS } from '../../kpi/dates';

// WhatsApp Business Cloud API configuration
export const WHATSAPP_API_URL = 'https://graph.facebook.com/v21.0';

export interface WhatsAppConfig {
  accessToken: string;
  phoneNumberId: string;
  appSecret: string;
  webhookVerifyToken: string;
  businessAccountId?: string;
  isEnabled: boolean;
  authMode?: 'manual' | 'oauth';
  oauthTokenExpiry?: string;
}

// Tenant-aware cached DB config to avoid per-message DB queries
const configCache = new Map<string, { data: any; fetchedAt: number }>();
const CACHE_TTL_MS = 60_000; // 60 seconds

export async function getDbWhatsappConfig(): Promise<any | null> {
  const tenantId = getTenantId() || '__default__';
  const now = Date.now();
  const cached = configCache.get(tenantId);
  if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  try {
    const config = await prisma.systemConfig.findFirst({
      select: { whatsappProvider: true },
    });
    const provider = config?.whatsappProvider as any;
    const decrypted = provider ? decryptProviderSecrets('whatsappProvider', provider) : null;
    configCache.set(tenantId, { data: decrypted, fetchedAt: now });
    return decrypted;
  } catch (error: any) {
    logger.warn('Failed to read WhatsApp config from DB, falling back to env vars', { error: error.message });
    return null;
  }
}

/** Clear cached DB config (call after admin saves new settings). */
export function clearWhatsAppConfigCache(): void {
  configCache.clear();
}

async function getConfig(): Promise<WhatsAppConfig> {
  const dbConfig = await getDbWhatsappConfig();

  // DB config takes precedence when present and enabled
  if (dbConfig && dbConfig.accessToken && dbConfig.phoneNumberId) {
    return {
      accessToken: dbConfig.accessToken,
      phoneNumberId: dbConfig.phoneNumberId,
      appSecret: dbConfig.appSecret || process.env.WHATSAPP_APP_SECRET || '',
      webhookVerifyToken: dbConfig.webhookVerifyToken || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
      businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
      isEnabled: isProviderEnabled(dbConfig),
      authMode: dbConfig.authMode,
      oauthTokenExpiry: dbConfig.oauthTokenExpiry,
    };
  }

  // Fall back to env vars
  return {
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    appSecret: process.env.WHATSAPP_APP_SECRET || '',
    webhookVerifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
    isEnabled: true,
  };
}

/** Meta error code (statuses[].errors[].code) -> short readable text */
export const WHATSAPP_FAILURE_REASONS: Record<number, string> = {
  130429: 'Too many messages sent at once. WhatsApp slowed this number down',
  131000: 'Something went wrong at WhatsApp',
  131008: 'The message had a missing or wrong field',
  131009: 'A message value was not valid',
  131026: 'This number is not on WhatsApp, or the customer cannot get messages from businesses',
  131031: 'The WhatsApp business account is locked',
  131047: 'More than 24 hours since the customer last wrote. Send a template instead',
  131049: 'WhatsApp declined to send this message to protect the customer experience',
  131051: 'This kind of message is not supported',
  131053: 'The media could not be uploaded',
  131056: 'Too many messages to this one number in a short time',
  132000: 'The template values do not match the template',
  132001: 'The template does not exist or is not approved',
  132012: 'A template value has the wrong format',
  132015: 'The template is paused because of low quality',
  132016: 'The template is disabled',
  190: 'The WhatsApp access token has expired. Connect WhatsApp again',
};

export function whatsappFailureReason(errors: any[] | undefined): string {
  const err = errors?.[0];
  if (!err) return 'WhatsApp could not deliver this message';
  const mapped = WHATSAPP_FAILURE_REASONS[Number(err.code)];
  if (mapped) return mapped;
  return String(err.title || err.message || 'WhatsApp could not deliver this message').substring(0, 200);
}

/** Time limits of the calls for a file. The browser waits 90 s for the whole send. */
const UPLOAD_TIMEOUT_MS = 30_000;
const SEND_TIMEOUT_MS = 15_000;
const MEDIA_TIMEOUT_MS = 15_000;

/**
 * Hosts a media download may come from, so the access token never leaves Meta. Suffix match.
 * GUESS until a real `GET /{media-id}` answer is read: correct it with WHATSAPP_MEDIA_HOSTS, no release needed.
 */
const DEFAULT_MEDIA_HOSTS = 'fbsbx.com,fbcdn.net,whatsapp.net';

function isMetaMediaUrl(url: string): boolean {
  const hosts = (process.env.WHATSAPP_MEDIA_HOSTS || DEFAULT_MEDIA_HOSTS).split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

const hostOf = (url: string): string => {
  try { return new URL(url).host; } catch { return 'not a URL'; }
};

/** Meta's error of a failed call: the code, and the reason in plain words. */
async function metaError(response: Response): Promise<{ code: number | null; reason: string; body: string }> {
  const body = await response.text().catch(() => '');
  let error: any;
  try { error = JSON.parse(body)?.error; } catch { /* not JSON */ }
  return { code: error?.code ?? null, reason: whatsappFailureReason(error ? [error] : undefined), body: body.substring(0, 1000) };
}

/** The config with a fresh enough token. */
async function sendConfig(): Promise<WhatsAppConfig> {
  let config = await getConfig();
  // On-demand token refresh for OAuth mode — only triggers when cron has failed
  // (within 1 day of expiry rather than 7, since cron handles proactive refresh)
  if (config.accessToken && config.phoneNumberId && config.authMode === 'oauth' && config.oauthTokenExpiry) {
    const expiryMs = new Date(config.oauthTokenExpiry).getTime();
    if (expiryMs - Date.now() < DAY_MS) {
      try {
        const result = await refreshTokenIfNeeded();
        if (result.refreshed) {
          config = await getConfig(); // re-read so this send uses the new token
        }
      } catch (err: any) {
        logger.warn('On-demand token refresh failed, proceeding with current token', { error: err.message });
      }
    }
  }
  return config;
}

/** Upload the file to Meta, then send it by its id. */
async function sendMedia(config: WhatsAppConfig, to: string, media: OutboundMedia, caption?: string): Promise<ProviderSendResult> {
  const auth = { 'Authorization': `Bearer ${config.accessToken}` };
  let mediaId: string | undefined;
  const kind = media.kind ?? 'image';
  const what = noun(kind);
  const refused = async (response: Response): Promise<ProviderSendResult> => {
    const { reason, body } = await metaError(response);
    logger.warn(`WhatsApp refused a ${what}`, { httpStatus: response.status, uploaded: !!mediaId, body });
    return { accepted: false, error: reason, mediaId };
  };
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', media.mimeType);
    form.append('file', new Blob([new Uint8Array(media.buffer)], { type: media.mimeType }), media.filename);
    const upload = await fetch(`${WHATSAPP_API_URL}/${config.phoneNumberId}/media`, {
      method: 'POST', headers: auth, body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!upload.ok) return await refused(upload);
    mediaId = ((await upload.json()) as { id?: string }).id;
    if (!mediaId) return { accepted: false, error: WHATSAPP_FAILURE_REASONS[131053] };

    const response = await fetch(`${WHATSAPP_API_URL}/${config.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to, type: kind,
        [kind]: { id: mediaId, ...(caption ? { caption } : {}), ...(kind === 'document' ? { filename: media.filename } : {}) },
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) return await refused(response);
    const data = (await response.json()) as { messages?: Array<{ id: string }> };
    return { accepted: true, providerMessageId: data.messages?.[0]?.id, mediaId };
  } catch (error: any) {
    if (error?.name !== 'TimeoutError') return { accepted: false, error: error?.message || 'WhatsApp request failed', mediaId };
    return {
      accepted: false,
      mediaId,
      // After the upload the message may have reached Meta: do not tell the person it surely did not
      error: mediaId
        ? `WhatsApp did not answer in time. The ${what} may have been sent, so check with the customer before you send it again`
        : `WhatsApp took too long to take the ${what}. It was not sent`,
    };
  }
}

/** Ask Meta where the file is, then download it from there. Both calls need the access token. */
async function fetchMedia(mediaId: string, opts?: { capture?: boolean }): Promise<MediaFetch> {
  const fail = (reason: string, meta: Record<string, unknown> = {}, gone = false): MediaFetch => {
    logger.warn('WhatsApp media not fetched', { mediaId, reason, gone, ...meta });
    return { ok: false, gone, reason };
  };
  const config = await sendConfig();
  if (!config.accessToken || !config.phoneNumberId) return fail('WhatsApp is not set up');
  const headers = { 'Authorization': `Bearer ${config.accessToken}` };
  // The limit covers the wait for the answer; the caller bounds the streaming of the body
  // A dropped connection is tried once more (many files asked for at once); a time limit is not
  const get = async (url: string): Promise<Response> => {
    for (let attempt = 1; ; attempt++) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), MEDIA_TIMEOUT_MS);
      try {
        return await fetch(url, { headers, signal: abort.signal });
      } catch (error) {
        if (attempt === 2 || abort.signal.aborted) throw error;
      } finally {
        clearTimeout(timer);
      }
    }
  };

  try {
    // A second round: the download address lasts 5 minutes only, so a 404 there is asked for once more
    for (let attempt = 1; attempt <= 2; attempt++) {
      const info = await get(`${WHATSAPP_API_URL}/${mediaId}`);
      if (!info.ok) {
        const { code, body } = await metaError(info);
        // GUESS: Meta does not document its answer for an expired or unknown id. 190 is a bad token, not a gone file
        const gone = (info.status === 400 || info.status === 404) && code !== 190;
        return fail('lookup refused', { httpStatus: info.status, body }, gone);
      }
      const { url } = (await info.json()) as { url?: string };
      if (!url || !isMetaMediaUrl(url)) return fail('download host not allowed', { host: url ? hostOf(url) : null });
      if (opts?.capture) logger.info('WhatsApp capture (temporary): media lookup', { mediaId, host: hostOf(url) });

      const file = await get(url);
      if (file.status === 404) {
        if (attempt === 1) continue;
        return fail('download not found', { httpStatus: 404 }, true);
      }
      if (!file.ok || !file.body) {
        const { body } = await metaError(file);
        return fail('download refused', { httpStatus: file.status, body });
      }
      if (file.url && !isMetaMediaUrl(file.url)) {
        await file.body.cancel();
        return fail('download host not allowed', { host: hostOf(file.url) });
      }
      const length = file.headers.get('content-length');
      return {
        ok: true,
        body: file.body,
        mimeType: (file.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(),
        length: length ? Number(length) : null,
      };
    }
    return fail('download not found', {}, true);
  } catch (error: any) {
    return fail(error?.message || 'WhatsApp request failed');
  }
}

const STATUS_MAP: Record<string, MessageStatus> = {
  sent: MessageStatus.sent,
  delivered: MessageStatus.delivered,
  read: MessageStatus.read,
  failed: MessageStatus.failed,
};

const MEDIA_KINDS = ['image', 'sticker', 'video', 'audio', 'document'] as const;

function locationOf(l: any): MessageLocation | undefined {
  if (typeof l?.latitude !== 'number' || typeof l?.longitude !== 'number') return undefined;
  return {
    latitude: l.latitude,
    longitude: l.longitude,
    ...(l.name ? { name: String(l.name) } : {}),
    ...(l.address ? { address: String(l.address) } : {}),
  };
}

function contactsOf(list: any): MessageContact[] | undefined {
  const out = (Array.isArray(list) ? list : []).map((c: any) => ({
    name: String(c?.name?.formatted_name ?? ''),
    phones: (c?.phones || []).map((p: any) => String(p?.phone || p?.wa_id || '')).filter(Boolean),
  }));
  return out.length ? out : undefined;
}

/** Statuses in one `change.value` of a Meta webhook. */
export function parseStatusesFromValue(value: any): ParsedStatus[] {
  const out: ParsedStatus[] = [];
  for (const s of value?.statuses || []) {
    const mapped = STATUS_MAP[s?.status];
    if (!s?.id || !mapped) {
      logger.warn('Unknown WhatsApp status update', { providerMessageId: s?.id, status: s?.status });
      continue;
    }
    out.push({
      providerMessageId: String(s.id),
      status: mapped,
      occurredAt: s.timestamp ? new Date(parseInt(s.timestamp, 10) * 1000) : new Date(),
      providerStatus: s.status,
      failureReason: mapped === MessageStatus.failed ? whatsappFailureReason(s.errors) : undefined,
      payload: s,
    });
  }
  return out;
}

function changeValues(req: CallbackRequest): any[] {
  const values: any[] = [];
  for (const entry of req.body?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field === 'messages' && change.value) values.push(change.value);
    }
  }
  return values;
}

export const whatsappCloudProvider: MessagingProvider = {
  channel: MessageChannel.whatsapp,
  name: 'whatsapp_cloud',

  async isEnabled() {
    const config = await getConfig();
    return !!config.accessToken && !!config.phoneNumberId && config.isEnabled;
  },

  fetchMedia,

  async send(input: ProviderSendInput): Promise<ProviderSendResult> {
    const config = await sendConfig();
    if (!config.accessToken || !config.phoneNumberId || !config.isEnabled) {
      return { accepted: false, error: 'provider_disabled' };
    }
    if (input.media) return sendMedia(config, input.to, input.media, input.body);

    let payload: object;
    if (input.template) {
      const { name, languageCode = 'en_US', bodyParams = [], headerParams = [], buttonPayloads = [] } = input.template;
      const components: any[] = [];
      if (headerParams.length > 0) {
        components.push({ type: 'header', parameters: headerParams.map((text) => ({ type: 'text', text })) });
      }
      if (bodyParams.length > 0) {
        components.push({ type: 'body', parameters: bodyParams.map((text) => ({ type: 'text', text })) });
      }
      buttonPayloads.forEach((p, i) => {
        components.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: p }] });
      });
      payload = {
        messaging_product: 'whatsapp',
        to: input.to,
        type: 'template',
        template: {
          name,
          language: { code: languageCode },
          components: components.length > 0 ? components : undefined,
        },
      };
    } else {
      payload = { messaging_product: 'whatsapp', to: input.to, type: 'text', text: { body: input.body ?? '' } };
    }

    try {
      const response = await fetch(`${WHATSAPP_API_URL}/${config.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${config.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const errorBody = await response.text();
        return { accepted: false, error: `WhatsApp API error ${response.status}: ${errorBody}` };
      }
      const data = (await response.json()) as { messages?: Array<{ id: string }> };
      return { accepted: true, providerMessageId: data.messages?.[0]?.id };
    } catch (error: any) {
      return { accepted: false, error: error.message || 'WhatsApp request failed' };
    }
  },

  parseStatusCallback(req: CallbackRequest): ParsedStatus[] {
    return changeValues(req).flatMap(parseStatusesFromValue);
  },

  parseInbound(req: CallbackRequest): ParsedInbound[] {
    const out: ParsedInbound[] = [];
    for (const value of changeValues(req)) {
      for (const m of value.messages || []) {
        let buttonPayload: string | null = null;
        let text = '';
        if (m.type === 'text') text = m.text?.body || '';
        else if (m.type === 'button') { text = m.button?.text || ''; buttonPayload = m.button?.payload || null; }
        else if (m.type === 'interactive') {
          text = m.interactive?.button_reply?.title || '';
          buttonPayload = m.interactive?.button_reply?.id || null;
        }
        let media: ParsedInbound['media'];
        let caption: string | undefined;
        const kind = MEDIA_KINDS.find((k) => k === m.type);
        if (kind) {
          const file = m[kind];
          if (kind === 'image' || kind === 'video' || kind === 'document') caption = String(file?.caption ?? '').trim() || undefined;
          if (file?.id) {
            media = {
              id: String(file.id),
              kind,
              mimeType: String(file.mime_type ?? ''),
              ...(kind === 'sticker' ? { animated: !!file.animated } : {}),
              ...(kind === 'audio' ? { voice: !!file.voice } : {}),
              ...(kind === 'document' ? { filename: safeFilename(file.filename, file.mime_type) } : {}),
            };
          } else {
            logger.warn('WhatsApp media message with no media id', { type: m.type, keys: Object.keys(file ?? {}) });
          }
        }
        const location = m.type === 'location' ? locationOf(m.location) : undefined;
        const contacts = m.type === 'contacts' ? contactsOf(m.contacts) : undefined;
        const reaction = m.type === 'reaction'
          ? { messageId: String(m.reaction?.message_id ?? ''), emoji: m.reaction?.emoji || null }
          : undefined;
        out.push({
          providerMessageId: m.id,
          from: m.from,
          type: m.type,
          text,
          buttonPayload,
          contextMessageId: m.context?.id ?? null,
          ...(media ? { media } : {}),
          ...(caption ? { caption } : {}),
          ...(location ? { location } : {}),
          ...(contacts ? { contacts } : {}),
          ...(m.type === 'unsupported' && m.unsupported?.type === 'album' ? { albumMarker: true } : {}),
          ...(reaction ? { reaction } : {}),
          occurredAt: m.timestamp ? new Date(parseInt(m.timestamp, 10) * 1000) : new Date(),
          raw: m,
        });
      }
    }
    return out;
  },
};
