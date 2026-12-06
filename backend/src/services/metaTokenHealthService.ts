import prisma from '../utils/prisma';
import logger from '../utils/logger';
import { debugToken } from './metaOAuthService';
import { decryptString } from '../utils/providerCrypto';
import { notify } from './inbox/inboxService';
import { resolveTenantId } from '../utils/tenantContext';
import { safeErrorMessage } from '../utils/safeError';
import { recordConnectionEvent } from './connections/connectionEventService';

const WARN_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const REVOKED_REASON = 'Meta access was removed. Reconnect Meta Ads.';
const EXPIRED_REASON = 'Meta access expired. Reconnect Meta Ads.';
const MISSING_SCOPE_REASON = 'Missing permission: ads_read';

const EMAIL_NOTE = 'It takes about one minute. Your orders and other data are safe.';

/** What the alert email says. The stored reason (Connections page) and the in-app text stay as they are. */
type EmailCopy = { reason: string; body: (accounts: string, store: string | null) => string };

type Health = { status: 'connected' | 'disconnected'; reason: string | null };
type Row = { id: number; name: string; status: string; statusReason: string | null };

const formatDate = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const forStore = (store: string | null) => (store ? ` for ${store}` : '');
const lostAccess = (reason: string): EmailCopy => ({
  reason,
  body: (accounts, store) =>
    `CodAdmin lost access to the Meta Ads account ${accounts}${forStore(store)}. Your ad spend and results stop updating until you reconnect.`,
});

/**
 * Set the health of some rows of the current tenant. Rows already in that state are left alone.
 * A change to Disconnected or to the 7-day warning alerts the owner and admins once (one message for the batch).
 */
async function applyHealth(rows: Row[], next: Health, alert: boolean, email?: EmailCopy): Promise<void> {
  const changed = rows.filter((r) => r.status !== next.status || r.statusReason !== next.reason);
  if (changed.length === 0) return;

  await prisma.metaAdAccount.updateMany({
    where: { id: { in: changed.map((r) => r.id) } },
    data: { status: next.status, statusReason: next.reason },
  });

  if (!alert || !next.reason) return;
  try {
    const names = changed.map((r) => r.name).join(', ');
    const title = next.status === 'disconnected' ? 'Meta Ads disconnected' : 'Meta Ads token expires soon';
    await recordConnectionEvent({ tenantId: resolveTenantId(), connection: 'meta', level: next.status === 'disconnected' ? 'error' : 'warning', message: `${title}. ${next.reason}`, data: { adAccountIds: changed.map((r) => r.id) } });
    await notify({
      tenantId: resolveTenantId(),
      event: 'system_problem',
      recipients: 'owner',
      title,
      message: `${next.reason} (${names})`,
      reason: email?.reason ?? next.reason,
      ...(email && { emailMessage: (store: string | null) => email.body(names, store), emailNote: EMAIL_NOTE }),
      data: { source: 'meta_ads_token', adAccountIds: changed.map((r) => r.id) },
    });
  } catch (err: any) {
    logger.error('Meta Ads token alert failed', { error: safeErrorMessage(err) });
  }
}

/**
 * Check every distinct Meta Ads token of the current tenant with debug_token and set each row's status.
 * Run it inside a tenant context. A failed check (network, Meta outage) changes nothing for that token.
 */
export async function checkAdsTokens(): Promise<void> {
  const rows = await prisma.metaAdAccount.findMany({
    select: { id: true, name: true, status: true, statusReason: true, accessToken: true, tokenType: true },
  });

  const byToken = new Map<string, typeof rows>();
  for (const row of rows) {
    const token = decryptString(row.accessToken);
    if (!token) continue;
    byToken.set(token, [...(byToken.get(token) || []), row]);
  }

  for (const [token, group] of byToken) {
    let info;
    try {
      info = await debugToken(token);
    } catch (err: any) {
      logger.warn('Meta Ads token check failed', { error: safeErrorMessage(err) });
      continue;
    }

    const now = Date.now();
    let next: Health = { status: 'connected', reason: null };
    let alert = true;
    let email: EmailCopy | undefined;
    if (!info.isValid) {
      next = { status: 'disconnected', reason: REVOKED_REASON };
      email = lostAccess('Meta access was removed');
    } else if (info.expiresAt && info.expiresAt.getTime() <= now) {
      next = { status: 'disconnected', reason: EXPIRED_REASON };
      email = lostAccess('Meta access expired');
    } else if (!info.scopes.includes('ads_read')) {
      next = { status: 'disconnected', reason: MISSING_SCOPE_REASON };
    } else if (info.type !== 'SYSTEM_USER' && info.expiresAt && info.expiresAt.getTime() - now < WARN_DAYS * DAY_MS) {
      next = { status: 'connected', reason: `Expires on ${formatDate(info.expiresAt)}. Reconnect Meta Ads.` };
      const date = formatDate(info.expiresAt);
      email = {
        reason: `Meta access expires on ${date}`,
        body: (accounts, store) =>
          `CodAdmin's access to the Meta Ads account ${accounts}${forStore(store)} ends on ${date}. Reconnect before then, or your ad spend and results stop updating.`,
      };
    } else {
      alert = false;
    }
    await applyHealth(group, next, alert, email);
  }
}

/**
 * Call this when a Meta Ads call fails. Error 190 (invalid token) marks the account Disconnected and alerts.
 * Returns true when the error was a token error. Run it inside the tenant context.
 */
export async function metaAdsApiError(adAccountId: number, err: unknown): Promise<boolean> {
  const e = err as any;
  const code = e?.code ?? e?.error?.code ?? e?.response?.error?.code;
  if (code !== 190) return false;
  const row = await prisma.metaAdAccount.findFirst({
    where: { id: adAccountId },
    select: { id: true, name: true, status: true, statusReason: true },
  });
  if (row) await applyHealth([row], { status: 'disconnected', reason: REVOKED_REASON }, true, lostAccess('Meta access was removed'));
  return true;
}
