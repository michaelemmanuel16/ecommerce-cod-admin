import { prismaBase } from '../../../utils/prisma';
import { clearAuthCache, validateKey } from '../../../mcp/auth';
import type { ToolContext } from '../../../tools/registry';
import { makeMcpKey } from './mcpKey';

/**
 * An AI agent as the MCP server sees it: a key of the named role, read through validateKey (so the access facts are the real ones,
 * with the role's confirm facts), as the ToolContext createServer builds. Channel mcp. Every agent user has base role `admin`.
 */
export async function agentOf(tenantId: string, opts: { slug: string; roleName?: string; roleId?: number; revokedAt?: Date }) {
  const made = await makeMcpKey(tenantId, { slug: opts.slug, roleName: opts.roleName, roleId: opts.roleId, revokedAt: opts.revokedAt });
  return { ...made, ctx: await contextOfKey(tenantId, made.key) };
}

/** The context of an existing key, read fresh (the auth cache is cleared first). */
export async function contextOfKey(tenantId: string, key: string): Promise<ToolContext> {
  clearAuthCache();
  const p = await validateKey(key);
  return { tenantId, actorId: p.userId, actorKind: p.actorKind, roleId: p.roleId, channel: 'mcp', keyId: p.keyId, access: p.access };
}

/** The tenant's role by name. */
export const roleByName = (tenantId: string, name: string) => prismaBase.role.findFirstOrThrow({ where: { tenantId, name } });
