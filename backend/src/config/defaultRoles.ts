import { UserRole } from '@prisma/client';
import { ToolName } from './toolPermissions';
import { PermissionGrid, mergeRolePermissions } from './defaultRolePermissions';

/** M2-T02: the roles every tenant starts with. M6 extends the shape (F-1150). */
export interface DefaultRole {
  name: string;
  area: string;
  contract: { purpose: string };
  /** Only the system role keeps a fixed list (registry tool names). Every other role's switches come from its grid. */
  tools?: ToolName[];
  isSystem: boolean;
  /** M6 (F-1155): the UserRole this role is the position role of (its base preset); none on a role that maps to no UserRole. */
  presetRole?: UserRole;
  /** M12 (OV4): switch keys (ROLE_TOOLS) of the write tools this role runs with no confirm. Money and destructive tools are never listed. */
  confirmFreeTools?: string[];
  /** A fixed permission grid. Roles mapped from a UserRole leave it out: their grid is the tenant's saved matrix for that UserRole. */
  permissions?: PermissionGrid;
}

/** The tool names in a role's `tools` JSON column; anything that is not a list reads as no tools. */
export function roleToolList(tools: unknown): string[] {
  return Array.isArray(tools) ? (tools as string[]) : [];
}

export const LEGACY_MCP_ROLE_NAME = 'Legacy MCP (14 tools)';

/**
 * The 14 tools old MCP keys were issued with. Frozen: a new tool is never added here, so the Legacy role cannot gain a tool
 * that moves money. (It is an allow-list; a tool nobody lists is not on the Legacy role.)
 */
export const LEGACY_TOOL_NAMES: readonly ToolName[] = Object.freeze([
  'agents_status', 'agents_performance', 'analytics_daily', 'analytics_weekly', 'analytics_monthly', 'customers_lookup', 'deliveries_active',
  'financial_summary', 'orders_search', 'orders_summary', 'orders_update_status', 'products_inventory', 'reps_status', 'reps_performance',
]);

/** D10: every non-admin role starts with these three switches on the no-confirm list (the role screen can turn the confirm back on). Switch keys (OV4). */
export const DEFAULT_CONFIRM_FREE: readonly string[] = Object.freeze(['comment_add', 'reminder_create', 'update_order_status']);

export const DEFAULT_ROLES: DefaultRole[] = [
  {
    name: 'Owner', presetRole: 'super_admin', area: 'Management', isSystem: false,
    contract: { purpose: 'Runs the business and sees everything.' },
  },
  {
    name: 'Call rep', presetRole: 'sales_rep', area: 'Sales', isSystem: false, confirmFreeTools: [...DEFAULT_CONFIRM_FREE],
    contract: { purpose: 'Calls new customers and confirms their orders.' },
  },
  {
    name: 'Delivery', presetRole: 'delivery_agent', area: 'Delivery', isSystem: false, confirmFreeTools: [...DEFAULT_CONFIRM_FREE],
    contract: { purpose: 'Delivers orders and collects the cash.' },
  },
  {
    name: 'Finance clerk', presetRole: 'accountant', area: 'Finance', isSystem: false, confirmFreeTools: [...DEFAULT_CONFIRM_FREE],
    contract: { purpose: 'Keeps the books and checks cash from deliveries.' },
  },
  {
    // No UserRole value: its holders keep base role `manager` (PRD F-1155).
    name: 'Marketing', presetRole: 'manager', area: 'Marketing', isSystem: false, confirmFreeTools: [...DEFAULT_CONFIRM_FREE],
    permissions: { orders: ['view'], customers: ['view'], analytics: ['view', 'export'], marketing: ['view', 'update'] },
    contract: { purpose: 'Runs ads and reads what they bring in.' },
  },
  {
    name: 'Stock keeper', presetRole: 'inventory_manager', area: 'Stock', isSystem: false, confirmFreeTools: [...DEFAULT_CONFIRM_FREE],
    contract: { purpose: 'Counts stock and prepares orders for dispatch.' },
  },
  { name: 'Admin', presetRole: 'admin', area: 'Management', isSystem: false, contract: { purpose: 'Runs the daily work of the business.' } },
  { name: 'Manager', presetRole: 'manager', area: 'Management', isSystem: false, confirmFreeTools: [...DEFAULT_CONFIRM_FREE], contract: { purpose: 'Leads the team and reads the numbers.' } },
  {
    // R6: the Logiswift sync keeps writing order status at once. Set here and by the M12 backfill only; the role has no screen (OV3).
    name: LEGACY_MCP_ROLE_NAME, area: 'Integrations', isSystem: true, confirmFreeTools: ['update_order_status'], tools: [...LEGACY_TOOL_NAMES],
    contract: { purpose: 'Old MCP keys keep working with all 14 tools until the owner tightens them.' },
  },
];

/** M6-T02 (F-1155): the position role each UserRole becomes. Marketing also has base role `manager` but is not the role mapped from it. */
export const ROLE_NAME_BY_USER_ROLE = Object.fromEntries(
  DEFAULT_ROLES.filter((r) => r.presetRole && r.name !== 'Marketing').map((r) => [r.presetRole, r.name]),
) as Record<UserRole, string>;

/** The Owner role is the one built from `super_admin`. It can never be deleted (F-1150). */
/** A role seeded for a UserRole (Owner, Admin, Manager, Call rep, ...): its name is the mapped name of its base role. Marketing is not one. */
export const isPositionRole = (role: { name: string; presetRole: UserRole | null }): boolean =>
  role.presetRole !== null && ROLE_NAME_BY_USER_ROLE[role.presetRole] === role.name;

/**
 * M12 (OV2): a key is an Admin agent when its role is the seeded Owner or Admin position role. Not any role with base role admin:
 * a custom role with base admin is not one. (Every agent User has role `admin`, so User.role says nothing.)
 */
export const isAdminAgentRole = (role: { name: string; presetRole: UserRole | null; isSystem: boolean }): boolean =>
  !role.isSystem && isPositionRole(role) && (role.presetRole === 'super_admin' || role.presetRole === 'admin');

export const isOwnerRole = (role: { presetRole: UserRole | null }): boolean => role.presetRole === 'super_admin';

/**
 * The rows of DEFAULT_ROLES for one tenant, without the tenant id. A role mapped from a UserRole gets the grid that UserRole
 * has now in the tenant's saved matrix (`stored` = SystemConfig.rolePermissions), so an edited matrix is copied, never reset.
 */
export function defaultRoleRows(stored: unknown) {
  const grids = mergeRolePermissions(stored);
  return DEFAULT_ROLES.map((r) => {
    const permissions = r.permissions ?? (r.presetRole ? grids[r.presetRole] : undefined);
    // Only the system role stores `tools` (registry tool names); the switches of every other role are read from its grid (M6-T04).
    return { ...r, kpis: [], permissions };
  });
}
