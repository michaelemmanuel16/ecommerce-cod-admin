import prisma from '../utils/prisma';
import { getTenantId } from '../utils/tenantContext';
import { getTenantMatrix, hasPermission } from './permissionService';
import { confirmFactsOfRole, registryToolsOfRole, splitCell } from '../config/roleToolRules';

/**
 * M2-T04: the database lookups behind the tool access decision. They live here because tool files and the
 * registry may not import the Prisma client (lint rule). Run them in the tenant context of the caller.
 */

/** What decides access for one actor: the user's base role and, when the call has a role, that role's tool names. */
export interface AccessFacts {
  /** Base role of the actor's user. Null when the user does not exist: nothing is permitted. */
  baseRole: string | null;
  /** The role's tool list. Null when the call has no role (no role filter). A role that is missing allows nothing. */
  roleTools: readonly string[] | null;
  /** M12: what the confirm gate reads of the role. Absent when the call has no role (no gate). A missing role is no Admin and has no no-confirm list. */
  confirm?: { admin: boolean; free: readonly string[] };
}

/** Load the actor's base role and the role's tool list: three reads (the matrix is cached), for the whole decision. */
export async function loadAccessFacts(actorId: number, roleId: number | null): Promise<AccessFacts> {
  const [user, role, matrix] = await Promise.all([
    prisma.user.findFirst({ where: { id: actorId }, select: { role: true } }),
    roleId === null ? null : prisma.role.findFirst({ where: { id: roleId }, select: { name: true, tools: true, isSystem: true, permissions: true, presetRole: true, confirmFreeTools: true } }),
    getTenantMatrix(getTenantId() ?? null),
  ]);
  return {
    baseRole: user?.role ?? null,
    // A role that is missing allows nothing; otherwise the registry tools whose cell the role's grid grants (F-1153).
    roleTools: roleId === null ? null : role ? registryToolsOfRole(role, matrix) : [],
    ...(roleId !== null && { confirm: role ? confirmFactsOfRole(role) : { admin: false, free: [] } }),
  };
}

/** Which of the permission cells ("resource:action") the base role holds. */
export async function permittedCells(baseRole: string | null, cells: readonly string[]): Promise<Set<string>> {
  if (baseRole === null) return new Set();
  const unique = [...new Set(cells)];
  const held = await Promise.all(unique.map((cell) => {
    const [resource, action] = splitCell(cell);
    return hasPermission({ role: baseRole }, resource, action);
  }));
  return new Set(unique.filter((_, i) => held[i]));
}
