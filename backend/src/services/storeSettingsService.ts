import prisma from '../utils/prisma';
import logger from '../utils/logger';
import { withoutTenant } from '../utils/tenantContext';
import { storeCountryCode } from '../utils/storeCountry';
import { cacheStoreSettings, FALLBACK_TIME_ZONE, StoreSettings } from '../utils/storeSettings';

const TTL_MS = 60_000;
const loadedAt = new Map<string, number>();

type Row = { id: string; region: string | null; currency: string | null; systemConfigs: { timeZone: string | null }[] };
const select = { id: true, region: true, currency: true, systemConfigs: { select: { timeZone: true }, take: 1 } } as const;

function remember(row: Row): StoreSettings {
  const settings = { timeZone: row.systemConfigs[0]?.timeZone || FALLBACK_TIME_ZONE, countryCode: storeCountryCode(row.region, row.currency) };
  cacheStoreSettings(row.id, settings);
  loadedAt.set(row.id, Date.now());
  return settings;
}

/** Read one tenant's zone and country now and cache them. Never throws: the readers fall back to UTC / no country. */
export async function refreshStoreSettings(tenantId: string): Promise<void> {
  try {
    const row = await withoutTenant('store-settings', () => prisma.tenant.findUnique({ where: { id: tenantId }, select }));
    if (row) remember(row as Row);
  } catch (err) {
    logger.debug('[storeSettings] refresh failed', { tenantId, err });
  }
}

/** Refresh only when the cached value is older than a minute (sign-in and public form requests call it). */
export async function ensureStoreSettings(tenantId: string): Promise<void> {
  const at = loadedAt.get(tenantId);
  if (at !== undefined && Date.now() - at < TTL_MS) return;
  await refreshStoreSettings(tenantId);
}

/** Load every tenant (start-up and a timer), so background jobs see each tenant's own zone. */
export async function primeStoreSettings(): Promise<void> {
  try {
    const rows = await withoutTenant('store-settings-all', () => prisma.tenant.findMany({ select }));
    for (const row of rows) remember(row as Row);
  } catch (err) {
    logger.warn('[storeSettings] prime failed', { err });
  }
}
