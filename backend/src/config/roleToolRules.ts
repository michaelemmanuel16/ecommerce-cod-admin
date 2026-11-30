import { UserRole } from '@prisma/client';
import { ALL_TOOL_NAMES, TOOL_PERMISSIONS, ToolName } from './toolPermissions';
import { PermissionGrid } from './defaultRolePermissions';
import { isAdminAgentRole, isPositionRole, roleToolList } from './defaultRoles';

/**
 * M6-T04 (F-1153): the tool switches of a role (19). `Role.tools` stores the keys of the switches that are on. Each switch is a
 * preset of matrix cells ("resource:action"): on means all its cells are granted. A write switch needs the read switch named in
 * `requires`. This is the one table; the count, the dependency rule and the cell sync all read it.
 *
 * Deviation from the PRD text: the PRD has one switch for both. "Update order status" grants only `orders:update_status` (the cell the
 * registry tool `orders_update_status` and the status endpoints check). "Edit orders" grants `orders:update` (the tool `order_update`,
 * which can change the total, so it is a money tool and its switch stays locked on Needs confirm). The split (M12-T15) keeps the
 * status switch freeable. A role that had the PRD switch has both cells in its grid, so both switches read on.
 */
export interface RoleTool { key: string; label: string; kind: 'read' | 'write'; cells: readonly string[]; requires?: string }

export const ROLE_TOOLS: readonly RoleTool[] = [
  { key: 'view_orders', label: 'View orders', kind: 'read', cells: ['orders:view'] },
  { key: 'view_customers', label: 'View customers', kind: 'read', cells: ['customers:view'] },
  { key: 'view_stock', label: 'View stock', kind: 'read', cells: ['products:view'] },
  { key: 'view_payouts', label: 'View payouts', kind: 'read', cells: ['payouts:view'] },
  { key: 'view_reports', label: 'View reports', kind: 'read', cells: ['analytics:view'] },
  { key: 'view_targets', label: 'View targets', kind: 'read', cells: ['targets:view'] },
  { key: 'export_data', label: 'Export data', kind: 'read', cells: ['analytics:export'] },
  { key: 'update_order_status', label: 'Update order status', kind: 'write', cells: ['orders:update_status'], requires: 'view_orders' },
  { key: 'edit_orders', label: 'Edit orders', kind: 'write', cells: ['orders:update'], requires: 'view_orders' },
  { key: 'assign_orders', label: 'Assign orders', kind: 'write', cells: ['orders:assign'], requires: 'view_orders' },
  { key: 'call_customers', label: 'Call customers', kind: 'write', cells: ['calls:create'], requires: 'view_customers' },
  { key: 'message_customers', label: 'Message customers', kind: 'write', cells: ['messages:create'], requires: 'view_customers' },
  { key: 'edit_products', label: 'Edit products', kind: 'write', cells: ['products:create', 'products:update'], requires: 'view_stock' },
  { key: 'adjust_stock', label: 'Adjust stock', kind: 'write', cells: ['products:update_stock'], requires: 'view_stock' },
  { key: 'record_payout', label: 'Record payout', kind: 'write', cells: ['payouts:create'], requires: 'view_payouts' },
  // M12-T03 (OV4): the write tools comment_add and reminder_create get a switch, so the no-confirm list has one key space (switch keys).
  { key: 'comment_add', label: 'Add comments', kind: 'write', cells: ['comments:create'], requires: 'view_orders' },
  { key: 'reminder_create', label: 'Create reminders', kind: 'write', cells: ['reminders:create'], requires: 'view_orders' },
  { key: 'edit_targets', label: 'Edit targets', kind: 'write', cells: ['targets:update'], requires: 'view_targets' },
  // No read switch for the team list: the cells users:create and users:update stand alone.
  { key: 'manage_team', label: 'Manage team', kind: 'write', cells: ['users:create', 'users:update'] },
];

export const ROLE_TOOL_TOTAL = ROLE_TOOLS.length;

/** The switch whose cells include the tool's permission cell: the key the no-confirm list stores for the tool. Null when no switch owns it. */
export const switchKeyOfTool = (tool: ToolName): string | null =>
  ROLE_TOOLS.find((t) => t.cells.includes(TOOL_PERMISSIONS[tool]))?.key ?? null;

/** What a screen needs to draw the switches: key, label and kind, in table order. The cells and `requires` stay on the server. */
export const ROLE_TOOL_CATALOG: ReadonlyArray<Pick<RoleTool, 'key' | 'label' | 'kind'>> = ROLE_TOOLS.map(({ key, label, kind }) => ({ key, label, kind }));

const BY_KEY = new Map(ROLE_TOOLS.map((t) => [t.key, t]));
export const isRoleTool = (key: string): boolean => BY_KEY.has(key);

/** "orders:view" -> ["orders", "view"]. */
export const splitCell = (cell: string): [string, string] => {
  const [resource, action] = cell.split(':');
  return [resource, action];
};

/** Does the grid give `action` on `resource`? */
export const grants = (grid: PermissionGrid, resource: string, action: string): boolean => (grid[resource] ?? []).includes(action);

/** The names of the read switches a set of switches lacks ("View orders"), in table order. */
export function missingReadTools(keys: readonly string[]): string[] {
  const on = new Set(keys);
  const missing = new Set<string>();
  for (const key of keys) {
    const need = BY_KEY.get(key)?.requires;
    if (need && !on.has(need)) missing.add(BY_KEY.get(need)!.label);
  }
  return [...missing];
}

/** The switches a grid turns on: those whose cells are all granted. */
export const switchesOn = (grid: PermissionGrid): string[] =>
  ROLE_TOOLS.filter((t) => t.cells.every((c) => grants(grid, ...splitCell(c)))).map((t) => t.key);

/**
 * The grid after the switches become `keys`. A switch that was on and is now off loses its cells, except a cell another switch
 * that stays on needs; a switch that is on gets all its cells. Cells no switch owns are not touched.
 */
export function applySwitches(grid: PermissionGrid, keys: readonly string[]): PermissionGrid {
  const next: PermissionGrid = Object.fromEntries(Object.entries(grid).map(([r, a]) => [r, [...a]]));
  const wanted = new Set(keys);
  const needed = new Map(ROLE_TOOLS.filter((t) => wanted.has(t.key)).flatMap((t) => t.cells).map((c) => [c, splitCell(c)] as const));
  const wasOn = new Set(switchesOn(grid));
  for (const tool of ROLE_TOOLS) {
    if (!wasOn.has(tool.key) || wanted.has(tool.key)) continue;
    for (const cell of tool.cells) {
      if (needed.has(cell)) continue;
      const [resource, action] = splitCell(cell);
      next[resource] = (next[resource] ?? []).filter((a) => a !== action);
    }
  }
  for (const [resource, action] of needed.values()) {
    next[resource] ??= [];
    if (!next[resource].includes(action)) next[resource].push(action);
  }
  return next;
}

/** The grid a set of switches gives on its own. */
export const gridFromSwitches = (keys: readonly string[]): PermissionGrid => applySwitches({}, keys);

const normal = (g: PermissionGrid) =>
  JSON.stringify(Object.entries(g).filter(([, a]) => a.length).map(([r, a]) => [r, [...a].sort()]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))));

export const sameGrid = (a: PermissionGrid, b: PermissionGrid): boolean => normal(a) === normal(b);

type GridSource = { permissions: unknown; presetRole: UserRole | null; name: string };

const isGrid = (v: unknown): v is PermissionGrid => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The grid a role gives its holders: its own `permissions`, else the tenant's matrix for its base role (`matrix`: always the tenant's,
 * from `getTenantMatrix`), else nothing. One rule for the middleware, the checks, the role views and the MCP keys.
 * A position role (Admin, Manager, ...: `name` says which) seeded before a resource existed has no key for it; that key comes from the
 * tenant's matrix for the base role. A key the role stores wins, an empty list included. A custom role never borrows keys.
 */
export function gridOfRole(role: GridSource, matrix: Record<string, PermissionGrid>): PermissionGrid {
  if (isGrid(role.permissions)) {
    return role.presetRole && isPositionRole({ name: role.name, presetRole: role.presetRole })
      ? { ...matrix[role.presetRole], ...role.permissions }
      : role.permissions;
  }
  return role.presetRole ? matrix[role.presetRole] ?? {} : {};
}

export const hasOwnGrid = (role: { permissions: unknown }): boolean => isGrid(role.permissions);

/** The registry tools (MCP) a grid allows: those whose cell in TOOL_PERMISSIONS the grid grants. */
export const registryToolsForGrid = (grid: PermissionGrid): string[] =>
  ALL_TOOL_NAMES.filter((t) => grants(grid, ...splitCell(TOOL_PERMISSIONS[t])));

/**
 * The registry tools an MCP key of this role may call (F-1153). A system role (Legacy MCP) keeps its stored list of registry
 * names; every other role gets the tools its grid allows.
 */
export function registryToolsOfRole(role: GridSource & { isSystem: boolean; tools: unknown }, matrix: Record<string, PermissionGrid>): string[] {
  if (role.isSystem) return roleToolList(role.tools).filter((t) => t in TOOL_PERMISSIONS);
  return registryToolsForGrid(gridOfRole(role, matrix));
}

/**
 * What the confirm gate reads of a role (M12-T03): is a key of this role an Admin agent, and which switches run with no confirm.
 * The Legacy role's list is the stored one, set in code and by the backfill only (OV3).
 */
export const confirmFactsOfRole = (role: { name: string; presetRole: UserRole | null; isSystem: boolean; confirmFreeTools: readonly string[] }) => ({
  admin: isAdminAgentRole(role),
  free: role.confirmFreeTools,
});
