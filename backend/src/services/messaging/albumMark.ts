/**
 * A WhatsApp album arrives as an `album` marker, then each photo and video as its own message that does not name the album.
 * The marker is remembered for the sender for a short time. In Redis; in this process when Redis is not ready.
 */
import { redis } from '../../middleware/cache.middleware';

export const ALBUM_TTL_MS = 90_000;
const local = new Map<string, { id: string; until: number }>();
const keyOf = (tenantId: string, phone: string) => `wa-album:${tenantId}:${phone}`;

export async function setAlbum(tenantId: string, phone: string, id: string): Promise<void> {
  const key = keyOf(tenantId, phone);
  if (redis.status === 'ready') {
    try {
      await redis.set(key, id, 'PX', ALBUM_TTL_MS);
      return;
    } catch { /* kept in this process instead */ }
  }
  local.set(key, { id, until: Date.now() + ALBUM_TTL_MS });
}

export async function getAlbum(tenantId: string, phone: string): Promise<string | null> {
  const key = keyOf(tenantId, phone);
  if (redis.status === 'ready') {
    try {
      const id = await redis.get(key);
      if (id) return id;
    } catch { /* look in this process */ }
  }
  const held = local.get(key);
  if (held && held.until > Date.now()) return held.id;
  local.delete(key);
  return null;
}

export async function clearAlbum(tenantId: string, phone: string): Promise<void> {
  const key = keyOf(tenantId, phone);
  local.delete(key);
  if (redis.status === 'ready') await redis.del(key).catch(() => {});
}
