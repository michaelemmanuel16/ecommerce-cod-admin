import { PixelConfig } from '../types/checkout-form';

declare global {
  interface Window {
    fbq?: (...args: any[]) => void;
    _fbq?: any;
    gtag?: (...args: any[]) => void;
    dataLayer?: any[];
    ttq?: {
      track: (event: string, data?: object) => void;
      load: (pixelId: string) => void;
      page: () => void;
    };
  }
}

function generateEventId(): string | undefined {
  return typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : undefined;
}

// Tracks which pixel+event combinations have already been sent to prevent
// duplicate beacons from React StrictMode, component remounts, etc.
const sentBeacons = new Set<string>();

function sendFbPixelBeacon(pixelId: string, event: string, params?: Record<string, string | number>, eventId?: string): void {
  const url = new URL('https://www.facebook.com/tr');
  url.searchParams.set('id', pixelId);
  url.searchParams.set('ev', event);
  url.searchParams.set('noscript', '1');
  if (eventId) {
    url.searchParams.set('eid', eventId);
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  const img = new Image(1, 1);
  img.style.display = 'none';
  img.onload = () => img.remove();
  img.onerror = () => img.remove();
  img.src = url.toString();
  (document.body ?? document.documentElement).appendChild(img);
}

function loadFacebookPixel(pixelId: string): void {
  if (!/^\d+$/.test(pixelId)) return;

  // Dedup: checkout is a single page with no SPA navigation, so one
  // PageView per pixel per module lifetime is correct.
  const beaconKey = `pageview-${pixelId}`;
  if (sentBeacons.has(beaconKey)) return;
  sentBeacons.add(beaconKey);

  const eventId = generateEventId();

  if (!window.fbq) {
    // Inject Facebook's exact standard pixel snippet via inline script.
    // This must run as a single inline script to ensure fbevents.js
    // fully initializes its internal pipeline (plugins, beacon sender).
    const script = document.createElement('script');
    script.textContent = eventId
      ? `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixelId}');fbq('track','PageView',{},{eventID:'${eventId}'});`
      : `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixelId}');fbq('track','PageView');`;
    document.head.appendChild(script);
  } else {
    // fbq already exists (e.g. GTM on WordPress parent page) —
    // still need to register our pixel ID so trackPurchase events route correctly
    window.fbq('init', pixelId);
    window.fbq('track', 'PageView', {}, eventId ? { eventID: eventId } : {});
  }

  // NOTE: Both fbq and the image beacon always fire together.
  // Facebook deduplicates via the shared eventID.
  // Intentional: fbevents.js can silently drop beacons even when fbq exists,
  // and fbq may have been pre-loaded by a parent page (e.g. GTM on WordPress).
  sendFbPixelBeacon(pixelId, 'PageView', undefined, eventId);
}

function loadGA4(measurementId: string): void {
  if (document.getElementById('ga4-script')) return;

  const script = document.createElement('script');
  script.id = 'ga4-script';
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
  document.head.appendChild(script);

  window.dataLayer = window.dataLayer || [];
  if (!window.gtag) {
    window.gtag = function (...args: any[]) {
      window.dataLayer!.push(args);
    };
  }
  window.gtag('js', new Date());
  window.gtag('config', measurementId);
}

function loadTikTokPixel(pixelId: string): void {
  if (document.getElementById('tiktok-pixel')) return;

  // Set up ttq stub
  if (!window.ttq) {
    const ttq: any = {
      _i: [],
      load: function (id: string) { this._i.push([id]); },
      track: function (event: string, data?: object) { this._i.push(['track', event, data]); },
      page: function () { this._i.push(['page']); },
    };
    window.ttq = ttq;
  }

  const script = document.createElement('script');
  script.id = 'tiktok-pixel';
  script.async = true;
  script.src = 'https://analytics.tiktok.com/i18n/pixel/events.js';
  document.head.appendChild(script);

  window.ttq!.load(pixelId);
  window.ttq!.page();
}

function loadGTM(containerId: string): void {
  if (document.getElementById('gtm-script')) return;

  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });

  const script = document.createElement('script');
  script.id = 'gtm-script';
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${containerId}`;
  document.head.appendChild(script);
}

export const PIXEL_PATTERNS: Record<string, RegExp> = {
  facebook: /^\d+$/,
  ga4: /^G-[A-Z0-9]+$/,
  tiktok: /^[A-Z0-9]+$/i,
  gtm: /^GTM-[A-Z0-9]+$/,
};

export function initPixels(config: PixelConfig): void {
  if (config.facebookPixelId && PIXEL_PATTERNS.facebook.test(config.facebookPixelId))
    loadFacebookPixel(config.facebookPixelId);
  if (config.googleAnalyticsId && PIXEL_PATTERNS.ga4.test(config.googleAnalyticsId))
    loadGA4(config.googleAnalyticsId);
  if (config.tiktokPixelId && PIXEL_PATTERNS.tiktok.test(config.tiktokPixelId))
    loadTikTokPixel(config.tiktokPixelId);
  if (config.googleTagManagerId && PIXEL_PATTERNS.gtm.test(config.googleTagManagerId))
    loadGTM(config.googleTagManagerId);
}

// Reads a browser cookie by exact name, URL-decoded. Returns undefined if absent.
// Only ever called with the literal names `_fbp`/`_fbc`, so `name` needs no
// regex-escaping.
function readCookie(name: string): string | undefined {
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : undefined;
}

/** Ad data from the ad click, sent with the order (M8b). Every value is text the server clamps and checks. */
export interface CheckoutAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  fbclid?: string;
  eventSourceUrl?: string;
}

const ATTRIBUTION_STORAGE_KEY = 'codadmin_attribution';

// The URL parameter that carries each stored value. The embed snippet puts the host page's values in the same
// parameters of the iframe URL, so one read covers the hosted page and the iframe.
const ATTRIBUTION_URL_KEYS = {
  utmSource: 'utm_source',
  utmMedium: 'utm_medium',
  utmCampaign: 'utm_campaign',
  utmTerm: 'utm_term',
  utmContent: 'utm_content',
  fbclid: 'fbclid',
} as const;

type StoredAttribution = Partial<Record<keyof typeof ATTRIBUTION_URL_KEYS, string>>;

function readStoredAttribution(): StoredAttribution {
  try {
    const raw = window.sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function isHttpUrl(value: string | null): value is string {
  if (!value) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// fbclid and utm_* from the page URL, kept in sessionStorage for the visit so a later step on the same visit (or a
// reload without the query) still has them. A value in the URL replaces the stored one. Works without storage.
// eventSourceUrl is the page URL, or the host page's URL (`src_url`) when the checkout runs in an embed iframe.
export function getAttribution(): CheckoutAttribution {
  const params = new URLSearchParams(window.location.search);
  const current: StoredAttribution = {};
  for (const [name, key] of Object.entries(ATTRIBUTION_URL_KEYS)) {
    const value = params.get(key)?.trim();
    if (value) current[name as keyof StoredAttribution] = value;
  }
  const merged = { ...readStoredAttribution(), ...current };
  if (Object.keys(current).length > 0) {
    try {
      window.sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      /* storage blocked: the values still go with this order */
    }
  }
  const srcUrl = params.get('src_url');
  return { ...merged, eventSourceUrl: isHttpUrl(srcUrl) ? srcUrl : window.location.href };
}

// Meta click identifiers for server-side (CAPI) matching. `_fbp` is set by
// fbevents.js; `_fbc` is derived from the `fbclid` URL param. When fbevents.js is
// blocked (common in the FB in-app browser) `_fbc` won't exist, so we reconstruct
// it from `fbclid` in Meta's canonical `fb.1.<ts>.<fbclid>` form. In an embed iframe
// the host page's cookies arrive as `_fbp` / `_fbc` URL parameters and are used when
// the checkout's own cookies are missing.
export function getFbCookies(): { fbp?: string; fbc?: string } {
  const params = new URLSearchParams(window.location.search);
  const fbp = readCookie('_fbp') || params.get('_fbp') || undefined;
  let fbc = readCookie('_fbc') || params.get('_fbc') || undefined;
  if (!fbc) {
    const fbclid = getAttribution().fbclid;
    if (fbclid) fbc = `fb.1.${Date.now()}.${fbclid}`;
  }
  const result: { fbp?: string; fbc?: string } = {};
  if (fbp) result.fbp = fbp;
  if (fbc) result.fbc = fbc;
  return result;
}

// Fires InitiateCheckout across all configured pixels. Returns the Facebook
// eventID so the caller can pass it to the server-side CAPI event for dedup
// (undefined when FB isn't configured or the event was already sent this session).
export function trackInitiateCheckout(config: PixelConfig): string | undefined {
  let eventId: string | undefined;

  if (config.facebookPixelId && /^\d+$/.test(config.facebookPixelId)) {
    const beaconKey = `initiatecheckout-${config.facebookPixelId}`;
    if (!sentBeacons.has(beaconKey)) {
      sentBeacons.add(beaconKey);
      eventId = generateEventId();
      if (window.fbq) {
        window.fbq('track', 'InitiateCheckout', {}, eventId ? { eventID: eventId } : {});
      }
      // Beacon fallback (this is the fix): unlike PageView/Purchase, InitiateCheckout
      // previously fired through fbq() ONLY. In the Facebook in-app browser
      // fbevents.js is routinely blocked or the page is killed before fbq's queue
      // flushes, so the event silently never reached Meta. The image beacon hits
      // facebook.com/tr directly and always lands; the shared eventID dedupes them.
      sendFbPixelBeacon(config.facebookPixelId, 'InitiateCheckout', undefined, eventId);
    }
  }

  if (config.googleAnalyticsId && window.gtag) {
    window.gtag('event', 'begin_checkout');
  }

  if (config.tiktokPixelId && window.ttq) {
    window.ttq.track('InitiateCheckout');
  }

  if (config.googleTagManagerId) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: 'begin_checkout' });
  }

  return eventId;
}

// The InitiateCheckout server-side mirror, shared by every checkout surface
// (hosted page + embed widget). Fires the client pixel, and when that produced a
// non-deduped eventId, forwards it to CAPI through the caller-supplied transport
// with the same eventId so Meta dedupes browser+server. Best-effort — the CAPI
// call is fire-and-forget and never disrupts checkout. Keeping the eventId guard
// + eventSourceUrl + fbp/fbc assembly here means the two surfaces can't drift.
export function fireInitiateCheckoutWithCapi(
  config: PixelConfig,
  sendCapi: (data: { eventId: string; eventSourceUrl: string; fbp?: string; fbc?: string }) => Promise<unknown>,
): void {
  const eventId = trackInitiateCheckout(config);
  if (!eventId || !config.facebookPixelId) return;
  void sendCapi({ eventId, eventSourceUrl: getAttribution().eventSourceUrl ?? window.location.href, ...getFbCookies() }).catch(() => {
    /* tracking is best-effort — never disrupt checkout */
  });
}

export function trackPurchase(config: PixelConfig, value: number, currency: string, orderId?: number | string): void {
  if (config.facebookPixelId && /^\d+$/.test(config.facebookPixelId)) {
    // Dedup by orderId when available; skip dedup if no orderId (can't reliably dedup)
    const purchaseKey = orderId != null ? `purchase-${config.facebookPixelId}-${orderId}` : null;
    if (!purchaseKey || !sentBeacons.has(purchaseKey)) {
      if (purchaseKey) sentBeacons.add(purchaseKey);
      // Match the server CAPI Purchase event_id, which is order.paymentReference
      // || String(order.id). This browser Purchase only fires for COD (no payment
      // reference), so the order id is the shared dedup key — a random UUID here
      // would make Meta count the browser and CAPI Purchase as two conversions.
      const eventId = orderId != null ? String(orderId) : generateEventId();
      if (window.fbq) {
        window.fbq('track', 'Purchase', { value, currency }, eventId ? { eventID: eventId } : {});
      }
      // NOTE: Both fbq and the image beacon always fire together.
      // Facebook deduplicates via the shared eventID.
      // Intentional: fbevents.js can silently drop beacons even when fbq exists.
      sendFbPixelBeacon(config.facebookPixelId, 'Purchase', { 'cd[value]': value, 'cd[currency]': currency }, eventId);
    }
  }

  if (config.googleAnalyticsId && window.gtag) {
    window.gtag('event', 'purchase', {
      currency,
      value,
      transaction_id: orderId ? String(orderId) : Date.now().toString(),
    });
  }

  if (config.tiktokPixelId && window.ttq) {
    window.ttq.track('CompletePayment', { value, currency });
  }

  if (config.googleTagManagerId) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({
      event: 'purchase',
      ecommerce: { value, currency },
    });
  }
}
