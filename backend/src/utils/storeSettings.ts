import { getTenantId } from './tenantContext';

/**
 * Per-tenant store settings the synchronous helpers need: the time zone (Settings > Business) and the country.
 * `services/storeSettingsService` fills this cache (on sign-in, at start-up, after a settings save); the readers here are
 * synchronous so date helpers keep their shape. Nothing is guessed: an unknown zone is UTC, an unknown country is null.
 */
export interface StoreSettings {
  timeZone: string;
  countryCode: string | null;
}

export const FALLBACK_TIME_ZONE = 'UTC';

const cache = new Map<string, StoreSettings>();
let testDefault: Partial<StoreSettings> | null = null;

export function cacheStoreSettings(tenantId: string, settings: StoreSettings): void {
  cache.set(tenantId, settings);
}

export function clearStoreSettings(tenantId?: string): void {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
}

/** Jest only: the answer for a tenant that has no cached settings (a unit test with a mocked database). */
export function setStoreSettingsTestDefault(settings: Partial<StoreSettings> | null): void {
  testDefault = settings;
}

function settingsOf(tenantId?: string | null): Partial<StoreSettings> | undefined {
  const id = tenantId ?? getTenantId();
  return (id ? cache.get(id) : undefined) ?? testDefault ?? undefined;
}

/** IANA zone of the tenant's store; UTC when it is not known yet. */
export const storeTimeZoneOf = (tenantId?: string | null): string => settingsOf(tenantId)?.timeZone || FALLBACK_TIME_ZONE;

/** ISO2 country of the tenant's store, or null when not known. */
export const storeCountryOf = (tenantId?: string | null): string | null => settingsOf(tenantId)?.countryCode ?? null;
