import sanitizeHtml from 'sanitize-html';
import { getFrontendUrl } from '../../utils/url';

/** Public, absolute logo URL: Gmail strips inline SVG, so the mark is a PNG the app serves (frontend/public/email). */
export const EMAIL_LOGO_URL = 'https://app.codadminpro.com/email/logo-mark.png';
const HELP_URL = 'https://codadminpro.com/contact';
const TERMS_URL = 'https://codadminpro.com/terms';
const PRIVACY_URL = 'https://codadminpro.com/privacy';

export interface BrandedEmailInput {
  title: string;
  /** "Hi Ama," */
  greeting?: string;
  /** Plain text. Dynamic text is escaped; wrap a word in **double stars** to make it bold. */
  paragraphs: string[];
  /** Label and value rows in the grey box. */
  details?: Array<{ label: string; value: string }>;
  button?: { label: string; url: string };
  /** Small grey line under the button. */
  note?: string;
  /** Red pill above the title, for example "Action needed". */
  tag?: string;
  /** Finishes "You got this email because ..." (no leading words, no final dot needed). */
  reason: string;
  /** Add the "Email settings" link in the footer. */
  showSettingsLink?: boolean;
  /** Show the "Button not working? Copy this link" line under a button. Default true. */
  linkFallback?: boolean;
}

export interface BrandedEmail { html: string; text: string }

/** Where a person turns email alerts on or off (Inbox, notification settings). */
export const emailSettingsUrl = () => `${getFrontendUrl()}/inbox?view=settings`;

/** HTML-escape one value (text or attribute). Slashes stay as they are, so URLs read normally. */
const escapeHtml = (v: string): string =>
  String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const P = 'margin:0 0 14px;font-size:15px;line-height:1.6;color:#272735;';
const withDot = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const bold = (s: string) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1');
const link = (url: string, label: string) => `<a href="${escapeHtml(url)}" style="color:#535461;">${escapeHtml(label)}</a>`;

export function renderBrandedEmail(input: BrandedEmailInput): BrandedEmail {
  const { title, greeting, paragraphs, details, button, note, tag, reason } = input;
  const fallback = !!button && input.linkFallback !== false;
  const year = new Date().getFullYear();
  const settingsUrl = input.showSettingsLink ? emailSettingsUrl() : null;

  const tagHtml = tag
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;"><tr><td style="background:#fdecec;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:600;color:#c0392b;">${escapeHtml(tag)}</td></tr></table>`
    : '';
  const greetingHtml = greeting ? `<p style="${P}">${escapeHtml(greeting)}</p>` : '';
  const paragraphsHtml = paragraphs.map((p) => `<p style="${P}">${bold(p)}</p>`).join('');
  const detailsHtml = details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 24px;background:#f4f5f9;border-radius:10px;"><tr><td style="padding:14px 16px;font-size:14px;line-height:1.7;color:#272735;">${details
        .map((d) => `<span style="color:#737484;">${escapeHtml(d.label)}</span>&nbsp;&nbsp; ${escapeHtml(d.value)}`)
        .join('<br>')}</td></tr></table>`
    : '';
  const buttonHtml = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;"><tr><td style="background:#5266eb;border-radius:10px;"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(button.label)}</a></td></tr></table>`
    : '';
  const noteHtml = note ? `<p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#737484;">${escapeHtml(note)}</p>` : '';
  const fallbackHtml = fallback
    ? `<p style="margin:12px 0 0;font-size:13px;line-height:1.6;color:#737484;">Button not working? Copy this link into your browser:<br><a href="${escapeHtml(button!.url)}" style="color:#5266eb;word-break:break-all;">${escapeHtml(button!.url)}</a></p>`
    : '';
  const links = [
    ...(settingsUrl ? [link(settingsUrl, 'Email settings')] : []),
    link(HELP_URL, 'Help'),
    link(TERMS_URL, 'Terms'),
    link(PRIVACY_URL, 'Privacy'),
  ].join(' &nbsp;·&nbsp; ');

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f9;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f5f9;">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="vertical-align:middle;"><img src="${EMAIL_LOGO_URL}" width="32" height="32" alt="CodAdmin" style="display:block;border:0;width:32px;height:32px;"></td>
          <td style="vertical-align:middle;padding-left:10px;font-size:19px;font-weight:700;color:#14151f;letter-spacing:-.2px;">CodAdmin</td>
        </tr></table>
      </td></tr>
      <tr><td style="background:#ffffff;border:1px solid #e4e6ee;border-radius:14px;padding:36px 36px 32px;">
        ${tagHtml}<h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:#14151f;font-weight:700;">${escapeHtml(title)}</h1>
        ${greetingHtml}${paragraphsHtml}${detailsHtml}${buttonHtml}${noteHtml}${fallbackHtml}
        <hr style="border:none;border-top:1px solid #e4e6ee;margin:28px 0 20px;">
        <p style="margin:0;font-size:15px;line-height:1.6;color:#272735;">Thanks,<br><b>The CodAdmin Team</b></p>
      </td></tr>
      <tr><td style="padding:24px 8px 0;text-align:center;font-size:12px;line-height:1.7;color:#737484;">
        <p style="margin:0 0 6px;">You got this email because ${escapeHtml(withDot(reason))}</p>
        <p style="margin:0 0 6px;">${links}</p>
        <p style="margin:0;">CodAdmin is a product of Manny Dynamics Limited. &copy; ${year}</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;

  const text = [
    title,
    '',
    ...(tag ? [`[${tag}]`, ''] : []),
    ...(greeting ? [greeting, ''] : []),
    ...paragraphs.flatMap((p) => [plain(p), '']),
    ...(details?.length ? [...details.map((d) => `${d.label}: ${d.value}`), ''] : []),
    ...(button ? [`${button.label}: ${button.url}`, ''] : []),
    ...(note ? [note, ''] : []),
    'Thanks,',
    'The CodAdmin Team',
    '',
    '--',
    `You got this email because ${withDot(reason)}`,
    ...(settingsUrl ? [`Email settings: ${settingsUrl}`] : []),
    `Help: ${HELP_URL}`,
    `Terms: ${TERMS_URL}`,
    `Privacy: ${PRIVACY_URL}`,
    `CodAdmin is a product of Manny Dynamics Limited. (c) ${year}`,
  ].join('\n');

  return { html, text };
}

// ---------- Buyer emails (a store writing to its buyers) ----------

const CODADMIN_URL = 'https://codadminpro.com';

export interface StoreEmailInput {
  storeName: string;
  /** Absolute http(s) address of the store logo. Any other value is ignored and the name is shown as text. */
  logoUrl?: string | null;
  /** The store's content: already rendered and sanitized HTML. */
  contentHtml: string;
  /** Finishes "You got this email because you ...": ordered from, or bought from, the store. */
  relation: 'ordered' | 'bought';
  /** Shows the Unsubscribe link in the footer (campaigns). */
  unsubscribeUrl?: string;
}

/** Removes every tag; sanitize-html also drops the content of script and style. Entities stay encoded. */
const stripTags = (html: string): string => sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} });

const decodeEntities = (s: string): string =>
  s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Plain-text form of rendered HTML: links keep their address, block ends become line breaks. */
export function htmlToText(html: string): string {
  const marked = html
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const l = stripTags(label).trim();
      return !l || l === href ? href : `${l} (${href})`;
    })
    .replace(/<\/(p|h[1-6]|tr|div|li)>|<br\s*\/?>|<hr[^>]*>/gi, '\n');
  return decodeEntities(stripTags(marked))
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Put a store's buyer email in the shared frame: the store name on top, CodAdmin only as a small "Sent with" line. */
export function renderStoreEmail(input: StoreEmailInput): BrandedEmail {
  const { storeName, logoUrl, contentHtml, relation, unsubscribeUrl } = input;
  const reason = `You got this email because you ${relation === 'ordered' ? 'ordered from' : 'bought from'} ${storeName}.`;
  const header = logoUrl && /^https?:\/\//i.test(logoUrl)
    ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(storeName)}" style="display:block;border:0;max-height:40px;width:auto;">`
    : escapeHtml(storeName);
  const unsubscribeHtml = unsubscribeUrl
    ? `<p style="margin:0 0 10px;"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#535461;">Unsubscribe</a></p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(storeName)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f9;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f5f9;">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 20px;font-size:20px;font-weight:700;color:#14151f;letter-spacing:-.2px;">${header}</td></tr>
      <tr><td style="background:#ffffff;border:1px solid #e4e6ee;border-radius:14px;padding:36px 36px 32px;font-size:15px;line-height:1.6;color:#272735;">
        ${contentHtml}
      </td></tr>
      <tr><td style="padding:24px 8px 0;text-align:center;font-size:12px;line-height:1.7;color:#737484;">
        <p style="margin:0 0 ${unsubscribeUrl ? 6 : 10}px;">${escapeHtml(reason)}</p>
        ${unsubscribeHtml}<p style="margin:0;font-size:11px;color:#9a9bab;">Sent with <a href="${CODADMIN_URL}" style="color:#737484;text-decoration:none;font-weight:600;">CodAdmin</a></p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;

  const text = [
    storeName,
    '',
    htmlToText(contentHtml),
    '',
    '--',
    reason,
    ...(unsubscribeUrl ? [`Unsubscribe: ${unsubscribeUrl}`] : []),
    `Sent with CodAdmin: ${CODADMIN_URL}`,
  ].join('\n');

  return { html, text };
}
