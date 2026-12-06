import prisma from '../../utils/prisma';
import logger from '../../utils/logger';
import { getTenantId } from '../../utils/tenantContext';
import { getDbEmailConfig } from '../messaging/providers/emailProvider';
import { renderStoreEmail, StoreEmailInput, BrandedEmail } from './layout';

/** The store's name and logo (null fields when the tenant cannot be read). */
export async function getStoreIdentity(): Promise<{ name: string; logo: string | null }> {
  const tenantId = getTenantId();
  if (!tenantId) return { name: '', logo: null };
  try {
    const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, logo: true } });
    return { name: t?.name?.trim() ?? '', logo: t?.logo ?? null };
  } catch (error: any) {
    logger.warn('Could not read the store for a buyer email', { error: error.message });
    return { name: '', logo: null };
  }
}

/** True when the store set up its own email provider in Connections: its buyer emails then go out without the CodAdmin frame. */
export async function storeHasOwnEmail(): Promise<boolean> {
  return (await getDbEmailConfig()) !== null;
}

/**
 * Wrap a store's buyer email in the store layout, only when the store has no email provider of its own.
 * Returns null when the email must go out as it is (own provider, or no store name to show).
 */
export async function wrapBuyerEmail(
  contentHtml: string,
  opts: Pick<StoreEmailInput, 'relation' | 'unsubscribeUrl'>,
): Promise<BrandedEmail | null> {
  if (await storeHasOwnEmail()) return null;
  const store = await getStoreIdentity();
  if (!store.name) return null;
  return renderStoreEmail({ storeName: store.name, logoUrl: store.logo, contentHtml, ...opts });
}
