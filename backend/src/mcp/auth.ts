import { createHash, randomBytes } from 'crypto';
import { PrismaClient, UserKind } from '@prisma/client';
import type { AccessFacts } from '../services/toolAccessService';
import { confirmFactsOfRole, registryToolsOfRole } from '../config/roleToolRules';
import { getTenantMatrix } from '../services/permissionService';
import { MCP_CONFIG } from './config';

/**
 * Who an MCP key acts as: the tenant, the key's user (the actor) and the key's role. `access` holds the user's base
 * role and the role's tool list, read with the key, so the access check needs no further lookup.
 */
export interface McpPrincipal {
  tenantId: string;
  keyId: string;
  userId: number;
  actorKind: UserKind;
  roleId: number;
  access: AccessFacts;
}

/** One entry per key (by key hash), valid until `expires`. At AUTH_CACHE_MAX entries the oldest one is dropped. */
const authCache = new Map<string, { principal: McpPrincipal; expires: number }>();
const AUTH_CACHE_MAX = 500;

let mcpPrisma: PrismaClient | null = null;

function getPrisma(): PrismaClient {
  if (!mcpPrisma) {
    // Separate Prisma client with small connection pool for MCP server
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error('DATABASE_URL environment variable is required');
    }
    const separator = url.includes('?') ? '&' : '?';
    mcpPrisma = new PrismaClient({
      datasources: {
        db: {
          url: `${url}${separator}connection_limit=${MCP_CONFIG.connectionPool.limit}`,
        },
      },
      log: [{ emit: 'event', level: 'error' }],
    });
  }
  return mcpPrisma;
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** A new raw MCP key: `mcp_` and 256 random bits as hex. Only its hash is stored. */
export function generateMcpKey(): string {
  return `mcp_${randomBytes(32).toString('hex')}`;
}

/**
 * Validate an API key and resolve who it acts as.
 * Uses un-extended PrismaClient (no tenant context needed for key lookup).
 * The result (with the user's base role and the role's tool list) is cached per key for 60 seconds, so an expired key or a deactivated user stops
 * working within 60 seconds. A revoked key is evicted at once (`evictKey`). A key with no user or no role (made before every key had both) is refused.
 */
export async function validateKey(apiKey: string): Promise<McpPrincipal> {
  const keyHash = hashApiKey(apiKey);
  const now = Date.now();

  // Cache is keyed on the hash, so a changed key never gets another key's tenant.
  const cached = authCache.get(keyHash);
  if (cached && now < cached.expires) return cached.principal;

  const prisma = getPrisma();

  const mcpKey = await prisma.mcpApiKey.findUnique({
    where: { keyHash },
    include: {
      user: { select: { id: true, kind: true, isActive: true, tenantId: true, role: true } },
      role: { select: { name: true, tools: true, isSystem: true, permissions: true, presetRole: true, confirmFreeTools: true } },
    },
  });

  if (!mcpKey) {
    throw new Error('Invalid API key');
  }

  if (mcpKey.revokedAt) {
    throw new Error('API key has been revoked');
  }

  if (mcpKey.expiresAt && mcpKey.expiresAt < new Date()) {
    throw new Error('API key has expired');
  }

  if (!mcpKey.tenantId) {
    throw new Error('API key is not linked to a tenant');
  }

  if (!mcpKey.user || mcpKey.user.tenantId !== mcpKey.tenantId) {
    throw new Error('API key is not linked to a user. Ask the owner to issue a new key.');
  }

  if (mcpKey.roleId === null || !mcpKey.role) {
    throw new Error('API key has no role. Ask the owner to issue a new key.');
  }

  if (!mcpKey.user.isActive) {
    throw new Error('The user of this API key is deactivated');
  }

  // Update lastUsedAt (fire-and-forget, don't block the tool call)
  prisma.mcpApiKey.update({
    where: { id: mcpKey.id },
    data: { lastUsedAt: new Date() },
  }).catch(() => {
    // Swallow update errors — lastUsedAt is non-critical
  });

  const principal: McpPrincipal = {
    tenantId: mcpKey.tenantId,
    keyId: mcpKey.id,
    userId: mcpKey.user.id,
    actorKind: mcpKey.user.kind,
    roleId: mcpKey.roleId,
    access: {
      baseRole: mcpKey.user.role,
      roleTools: registryToolsOfRole(mcpKey.role, await getTenantMatrix(mcpKey.tenantId)),
      confirm: confirmFactsOfRole(mcpKey.role),
    },
  };
  if (authCache.size >= AUTH_CACHE_MAX) authCache.delete(authCache.keys().next().value!);
  authCache.set(keyHash, { principal, expires: now + MCP_CONFIG.auth.cacheTtlMs });

  return principal;
}

/**
 * Drop one key's cache entry, so a revoked key stops working at once. Per process: a multi-instance deploy would need a shared signal.
 */
export function evictKey(keyHash: string): void {
  authCache.delete(keyHash);
}

/**
 * Clear the auth cache: one tenant's keys, or all of them when no tenant is given (tests, platform paths).
 */
export function clearAuthCache(tenantId?: string | null): void {
  if (!tenantId) return authCache.clear();
  for (const [hash, entry] of authCache) if (entry.principal.tenantId === tenantId) authCache.delete(hash);
}

/**
 * Disconnect the MCP Prisma client. Call on shutdown.
 */
export async function disconnectPrisma(): Promise<void> {
  if (mcpPrisma) {
    await mcpPrisma.$disconnect();
    mcpPrisma = null;
  }
}
