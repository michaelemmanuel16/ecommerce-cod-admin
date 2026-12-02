import { Response } from 'express';
import { AuthRequest } from '../types';
import logger from '../utils/logger';
import { safeErrorMessage } from '../utils/safeError';
import { isOAuthConfigured } from '../services/metaOAuthService';
import { resolveTenantId } from '../utils/tenantContext';
import prisma from '../utils/prisma';
import { runAccountPull } from '../services/marketing/metaPullRunner';
import {
  MetaAdsError,
  initiateAdsOAuth,
  completeAdsCallback,
  listPickAccounts,
  savePick,
  listAccounts,
  setEnabled,
  setConversionIds,
  parseConversionId,
  deleteAccount,
} from '../services/metaAdsConnectionService';

function fail(res: Response, err: any, what: string): void {
  if (err instanceof MetaAdsError) {
    res.status(err.status).json({ error: safeErrorMessage(err) });
    return;
  }
  logger.error(`Meta Ads: ${what} failed`, { error: err.message });
  res.status(500).json({ error: `Failed to ${what}` });
}

const accountId = (req: AuthRequest) => parseInt(req.params.id, 10);

/** POST /api/meta-ads/oauth/initiate */
export async function initiate(req: AuthRequest, res: Response): Promise<void> {
  try {
    if (!isOAuthConfigured()) {
      res.status(400).json({ error: 'Meta OAuth not configured. Set META_APP_ID and META_APP_SECRET.' });
      return;
    }
    res.json({ authUrl: initiateAdsOAuth(req.user!.id, resolveTenantId()) });
  } catch (err: any) {
    fail(res, err, 'start the Meta Ads connection');
  }
}

/** GET /api/meta-ads/oauth/callback (public; the CSRF state authenticates it) */
export async function callback(req: AuthRequest, res: Response): Promise<void> {
  res.redirect(await completeAdsCallback(req.query as Record<string, string | undefined>));
}

/** GET /api/meta-ads/oauth/pick/:pickId */
export async function pickList(req: AuthRequest, res: Response): Promise<void> {
  try {
    res.json({ accounts: await listPickAccounts(req.params.pickId, req.user!.id) });
  } catch (err: any) {
    fail(res, err, 'list ad accounts');
  }
}

/** POST /api/meta-ads/oauth/pick/:pickId  { accountIds } */
export async function pickSave(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { accountIds } = req.body || {};
    if (!Array.isArray(accountIds) || accountIds.length === 0 || !accountIds.every((i) => typeof i === 'string' && /^(act_)?\d+$/.test(i))) {
      res.status(400).json({ error: 'accountIds must be a list of ad account ids' });
      return;
    }
    res.json(await savePick(req.params.pickId, req.user!.id, accountIds));
  } catch (err: any) {
    fail(res, err, 'save ad accounts');
  }
}

/** GET /api/meta-ads/accounts */
export async function list(_req: AuthRequest, res: Response): Promise<void> {
  try {
    res.json({ accounts: await listAccounts() });
  } catch (err: any) {
    fail(res, err, 'list ad accounts');
  }
}

/** PATCH /api/meta-ads/accounts/:id  { enabled } */
export async function toggle(req: AuthRequest, res: Response): Promise<void> {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled must be true or false' });
      return;
    }
    res.json(await setEnabled(accountId(req), req.body.enabled));
  } catch (err: any) {
    fail(res, err, 'update the ad account');
  }
}

/** PATCH /api/meta-ads/accounts/:id/conversions  { confirmedConversionId, deliveredConversionId }  (null or empty clears; else 6-20 digits) */
export async function setConversions(req: AuthRequest, res: Response): Promise<void> {
  try {
    const confirmed = parseConversionId(req.body?.confirmedConversionId);
    const delivered = parseConversionId(req.body?.deliveredConversionId);
    if (confirmed === undefined || delivered === undefined) {
      res.status(400).json({ error: 'A custom conversion ID is 6 to 20 digits. Leave it empty to clear it.' });
      return;
    }
    res.json(await setConversionIds(accountId(req), confirmed, delivered));
  } catch (err: any) {
    fail(res, err, 'save the custom conversion IDs');
  }
}

/** DELETE /api/meta-ads/accounts/:id */
export async function remove(req: AuthRequest, res: Response): Promise<void> {
  try {
    res.json(await deleteAccount(accountId(req)));
  } catch (err: any) {
    fail(res, err, 'disconnect the ad account');
  }
}

/** POST /api/meta-ads/accounts/:id/refresh  Pull the last 3 days now and post the spend. One call per account per 5 minutes (route). */
export async function refresh(req: AuthRequest, res: Response): Promise<void> {
  try {
    const id = accountId(req);
    if (!(await prisma.metaAdAccount.findFirst({ where: { id }, select: { id: true } }))) {
      res.status(404).json({ error: 'Ad account not found' });
      return;
    }
    const days = await runAccountPull(id);
    const row = await prisma.metaAdAccount.findFirst({ where: { id }, select: { lastPulledAt: true, lastPullError: true } });
    res.json({ lastPulledAt: row?.lastPulledAt ?? null, days, lastPullError: row?.lastPullError ?? null });
  } catch (err: any) {
    fail(res, err, 'refresh the ad account');
  }
}
