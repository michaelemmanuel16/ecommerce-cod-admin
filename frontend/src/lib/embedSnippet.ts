/**
 * Builds the JS auto-resize embed snippet for a checkout form. This is the
 * "Method 2" variant from the deprecated EmbedCodeModal: 100% width, height
 * grows to match the iframe's content via postMessage. No tenant-tunable
 * dimensions (E6 of MAN-67).
 *
 * The slug is HTML-escaped before interpolation so a malicious slug cannot
 * break out of the script tag.
 */

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return c;
    }
  });

const escapeJsString = (s: string): string =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    // Escape `<` so a slug containing `</script>` cannot terminate the
    // surrounding <script> block in the embed snippet.
    .replace(/</g, '\\u003c');

export interface EmbedSnippetForm {
  slug: string;
  name?: string;
}

/**
 * Host customers open the checkout on (F-410). `VITE_PUBLIC_CHECKOUT_URL` when set (for example
 * https://pay.example.com), else the host this app runs on. Links, the embed snippet and the iframe all use it.
 */
export const publicOrigin = (): string => {
  const set = String(import.meta.env.VITE_PUBLIC_CHECKOUT_URL ?? '').trim().replace(/\/+$/, '');
  return set || window.location.origin;
};

export const formUrl = (slug: string, origin: string = publicOrigin()): string =>
  `${origin}/form/${slug}`;

/**
 * The iframe snippet also forwards the host page's ad data (fbclid, utm_*, page URL as `src_url`, `_fbp` / `_fbc`
 * cookies) in the iframe URL, so the order keeps its ad source. The checkout page reads them (utils/pixelTracking).
 */
export const buildEmbedSnippet = (
  form: EmbedSnippetForm,
  origin: string = publicOrigin()
): string => {
  const safeSlug = escapeHtml(form.slug);
  const jsSlug = escapeJsString(form.slug);
  const jsOrigin = escapeJsString(origin);
  const title = escapeJsString(form.name || form.slug);
  const url = `${origin}/form/${jsSlug}`;
  const containerId = `checkout-form-${safeSlug}`;

  return `<div id="${containerId}"></div>
<script>
  (function() {
    var iframe = document.createElement('iframe');
    // Pass the host page's ad data to the checkout: fbclid, utm_*, its URL (src_url) and its _fbp / _fbc cookies.
    var params = new URLSearchParams();
    var hostParams = new URLSearchParams(window.location.search);
    ['fbclid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function(k) {
      var v = hostParams.get(k);
      if (v) params.set(k, v);
    });
    params.set('src_url', window.location.href);
    document.cookie.split('; ').forEach(function(c) {
      var i = c.indexOf('=');
      var name = c.slice(0, i);
      if (name === '_fbp' || name === '_fbc') {
        try { params.set(name, decodeURIComponent(c.slice(i + 1))); } catch (err) {}
      }
    });
    iframe.src = '${url}?' + params.toString();
    iframe.title = '${title}';
    iframe.style.width = '100%';
    iframe.style.minHeight = '800px';
    iframe.style.border = 'none';
    iframe.style.maxWidth = '1200px';
    iframe.style.margin = '0 auto';
    iframe.style.display = 'block';
    iframe.setAttribute('scrolling', 'auto');
    iframe.setAttribute('allowtransparency', 'true');

    window.addEventListener('message', function(e) {
      if (e.origin === '${jsOrigin}' && e.data && e.data.type === 'checkout-resize') {
        iframe.style.height = e.data.height + 'px';
      }
    });

    document.getElementById('${containerId}').appendChild(iframe);
  })();
</script>`;
};

/**
 * Builds the inline JS-widget snippet (Mode A) for a checkout form. Unlike the
 * iframe snippet above, this renders the checkout directly into the host page
 * (inside a Shadow root) via embed.js. Optionally locks the checkout to a single
 * package via data-package + data-lock.
 *
 * The slug is HTML-escaped so a malicious slug cannot break out of the attribute.
 */
export const buildWidgetSnippet = (
  form: EmbedSnippetForm,
  origin: string = publicOrigin(),
  lockedPackageId?: number | null,
): string => {
  const safeSlug = escapeHtml(form.slug);
  const lockAttrs =
    lockedPackageId && lockedPackageId > 0
      ? ` data-package="${lockedPackageId}" data-lock="1"`
      : '';
  return `<div data-codadmin-checkout data-slug="${safeSlug}"${lockAttrs}></div>
<script src="${origin}/embed.js" defer></script>`;
};
