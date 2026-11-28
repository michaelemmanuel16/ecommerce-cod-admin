import { isIP } from 'net';

/** Ad data as a form, a checkout page or a webhook sender supplies it. Every value is untrusted text. */
export type AttributionInput = {
  fbc?: string | null;
  fbp?: string | null;
  fbclid?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmTerm?: string | null;
  utmContent?: string | null;
  clientIp?: string | null;
  clientUserAgent?: string | null;
  eventSourceUrl?: string | null;
};

/** The Order columns that hold ad data (M8b). */
export type OrderAttribution = {
  fbc: string | null;
  fbp: string | null;
  clientIp: string | null;
  clientUserAgent: string | null;
  eventSourceUrl: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  metaCampaignId: string | null;
  metaAdsetId: string | null;
  metaAdId: string | null;
  attributionQuality: 'full' | 'phone_only' | 'none';
};

const MAX_LEN = 255;
const MAX_URL_LEN = 2048;
/** A Meta campaign, ad set or ad id: digits only. */
const META_ID = /^\d{6,20}$/;
/** True for a Meta campaign, ad set, ad or custom conversion id (6-20 digits). */
export const isMetaId = (v: string): boolean => META_ID.test(v);

/** Keep only a non-empty string, trimmed and capped before it touches the DB or the CAPI payload. */
export const clampTracking = (v: unknown, max = MAX_LEN): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const httpUrl = (v: unknown): string | null => {
  const s = clampTracking(v, MAX_URL_LEN);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? s : null;
  } catch {
    return null;
  }
};

const metaId = (v: string | null): string | null => (v && isMetaId(v) ? v : null);

/** `full` with an fbc or fbp, else `phone_only` with a phone, else `none`. */
export const attributionQuality = (p: { fbc?: string | null; fbp?: string | null; hasPhone: boolean }): OrderAttribution['attributionQuality'] =>
  p.fbc || p.fbp ? 'full' : p.hasPhone ? 'phone_only' : 'none';

/**
 * Turn raw ad data into the Order columns. fbc is built from fbclid (`fb.1.<ms>.<fbclid>`) only when no fbc came in.
 * The Meta ids come from the utm values (url_tags: campaign / term / content) only when they are numeric ids.
 * Quality: `full` with an fbc or fbp, else `phone_only` with a phone, else `none`.
 */
export function buildAttribution(
  input: AttributionInput,
  opts: { now: Date; hasPhone: boolean },
): OrderAttribution {
  const fbp = clampTracking(input.fbp);
  const fbclid = clampTracking(input.fbclid);
  const fbc = clampTracking(input.fbc) ?? (fbclid ? `fb.1.${opts.now.getTime()}.${fbclid}` : null);
  const utmCampaign = clampTracking(input.utmCampaign);
  const utmTerm = clampTracking(input.utmTerm);
  const utmContent = clampTracking(input.utmContent);
  const ip = clampTracking(input.clientIp);

  return {
    fbc,
    fbp,
    clientIp: ip && isIP(ip) ? ip : null,
    clientUserAgent: clampTracking(input.clientUserAgent),
    eventSourceUrl: httpUrl(input.eventSourceUrl),
    utmSource: clampTracking(input.utmSource),
    utmMedium: clampTracking(input.utmMedium),
    utmCampaign,
    utmTerm,
    utmContent,
    metaCampaignId: metaId(utmCampaign),
    metaAdsetId: metaId(utmTerm),
    metaAdId: metaId(utmContent),
    attributionQuality: attributionQuality({ fbc, fbp, hasPhone: opts.hasPhone }),
  };
}
