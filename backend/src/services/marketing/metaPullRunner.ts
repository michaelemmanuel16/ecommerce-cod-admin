import logger from '../../utils/logger';
import { pullAccount, pullAccountAds } from './metaInsightsService';
import { postMetaSpend } from './metaLedgerService';
import { safeErrorMessage } from '../../utils/safeError';


/**
 * Pull the last 3 days of one ad account, then post the spend of those days to the ledger.
 * Run inside the tenant context. Returns the dates pulled ([] when the account was skipped or the pull failed).
 * Then the ad-level rows for the same days (a failure there is logged only). A ledger failure is logged and does not fail the pull (the next run posts the difference).
 */
export async function runAccountPull(adAccountId: number): Promise<string[]> {
  const dates = await pullAccount(adAccountId, 3);
  if (dates.length === 0) return dates;
  try {
    await postMetaSpend(adAccountId, dates);
  } catch (err: any) {
    logger.error('Meta spend ledger posting failed', { adAccountId, error: safeErrorMessage(err) });
  }
  // Ad-level rows: own failure handling, never blocks or undoes the campaign pull.
  await pullAccountAds(adAccountId, dates);
  return dates;
}
