import { describe, it, expect } from '@jest/globals';
import {
  ROLE_TOOLS, ROLE_TOOL_TOTAL, switchKeyOfTool, applySwitches, gridFromSwitches, missingReadTools, gridOfRole, registryToolsForGrid, registryToolsOfRole, sameGrid, switchesOn,
} from '../../config/roleToolRules';
import { PERMISSION_CATALOG, defaultRolePermissions, unionPermissions } from '../../config/defaultRolePermissions';
import { ALL_TOOL_NAMES } from '../../config/toolPermissions';

describe('the 19 switches (M6-T04, F-1153; M12 adds comment_add, reminder_create and edit_orders)', () => {
  it('are 7 read and 12 write, and every cell is in the permission catalog', () => {
    expect(ROLE_TOOL_TOTAL).toBe(19);
    expect(ROLE_TOOLS.filter((t) => t.kind === 'read')).toHaveLength(7);
    expect(ROLE_TOOLS.filter((t) => t.kind === 'write')).toHaveLength(12);
    for (const tool of ROLE_TOOLS) {
      for (const cell of tool.cells) {
        const [resource, action] = cell.split(':');
        expect(PERMISSION_CATALOG[resource]).toContain(action);
      }
      if (tool.requires) expect(ROLE_TOOLS.find((t) => t.key === tool.requires)?.kind).toBe('read');
    }
  });

  it('a write switch without its read switch names the read switch', () => {
    expect(missingReadTools(['update_order_status'])).toEqual(['View orders']);
    expect(missingReadTools(['update_order_status', 'view_customers'])).toEqual(['View orders']);
    expect(missingReadTools(['update_order_status', 'view_orders'])).toEqual([]);
    expect(missingReadTools(['edit_targets', 'adjust_stock'])).toEqual(['View targets', 'View stock']);
    expect(missingReadTools(['manage_team', 'view_orders'])).toEqual([]);
  });

  it('a switch is on when all its cells are granted', () => {
    expect(switchesOn({ products: ['view', 'create'] })).toEqual(['view_stock']);
    expect(switchesOn({ products: ['view', 'create', 'update'] })).toEqual(['view_stock', 'edit_products']);
    expect(switchesOn({ users: ['create'] })).toEqual([]);
  });

  it('turning a switch off removes its cells, but not a cell another switch that stays on needs', () => {
    const grid = gridFromSwitches(['view_stock', 'edit_products', 'adjust_stock']);
    expect(grid.products.sort()).toEqual(['create', 'update', 'update_stock', 'view']);
    const off = applySwitches(grid, ['view_stock', 'adjust_stock']);
    expect(off.products.sort()).toEqual(['update_stock', 'view']);
    // cells no switch owns are kept
    expect(applySwitches({ gl: ['view'], orders: ['view', 'delete'] }, ['view_orders']).gl).toEqual(['view']);
    expect(applySwitches({ orders: ['view', 'delete'] }, []).orders).toEqual(['delete']);
  });

  it('the grid of the switches turns on exactly those switches', () => {
    for (const keys of [[], ['view_orders'], ['view_orders', 'assign_orders', 'update_order_status'], ROLE_TOOLS.map((t) => t.key)]) {
      expect(switchesOn(gridFromSwitches(keys)).sort()).toEqual([...keys].sort());
    }
  });

  it('the Owner defaults turn on all 19', () => {
    expect(switchesOn(defaultRolePermissions().super_admin)).toHaveLength(19);
  });

  it('status and order edits are two switches (M12-T15): both cells read both on, one cell reads one', () => {
    expect(switchesOn({ orders: ['view', 'update', 'update_status'] })).toEqual(['view_orders', 'update_order_status', 'edit_orders']);
    expect(switchesOn({ orders: ['view', 'update_status'] })).toEqual(['view_orders', 'update_order_status']);
    expect(switchesOn({ orders: ['view', 'update'] })).toEqual(['view_orders', 'edit_orders']);
    expect(gridFromSwitches(['view_orders', 'update_order_status']).orders.sort()).toEqual(['update_status', 'view']);
    expect(switchKeyOfTool('order_update')).toBe('edit_orders');
    expect(switchKeyOfTool('orders_update_status')).toBe('update_order_status');
  });

  it('sameGrid ignores order and empty lists', () => {
    expect(sameGrid({ a: ['x', 'y'], b: [] }, { a: ['y', 'x'] })).toBe(true);
    expect(sameGrid({ a: ['x'] }, { a: ['y'] })).toBe(false);
  });
});

describe('MCP tools follow the grid (F-1153)', () => {
  it('a registry tool is allowed when its cell is granted', () => {
    expect(registryToolsForGrid({ orders: ['view'] }).sort()).toEqual(['deliveries_active', 'orders_search', 'orders_summary']);
    expect(registryToolsForGrid({})).toEqual([]);
    expect(registryToolsForGrid(defaultRolePermissions().super_admin)).toHaveLength(ALL_TOOL_NAMES.length);
  });

  it('the system role keeps its stored list; other roles use the grid', () => {
    expect(registryToolsOfRole({ name: 'Legacy MCP (14 tools)', isSystem: true, tools: ['orders_search', 'not_a_tool'], permissions: null, presetRole: null }, defaultRolePermissions())).toEqual(['orders_search']);
    expect(registryToolsOfRole({ name: 'Reader', isSystem: false, tools: ['orders_search'], permissions: { customers: ['view'] }, presetRole: null }, defaultRolePermissions())).toEqual(['customers_lookup']);
    expect(registryToolsOfRole({ name: 'Finance clerk', isSystem: false, tools: [], permissions: null, presetRole: 'accountant' }, defaultRolePermissions())).toContain('financial_summary');
    // the matrix is the tenant's: a widened matrix widens a role that has no grid of its own
    const widened = { ...defaultRolePermissions(), manager: { ...defaultRolePermissions().manager, financial: ['view', 'update'] } };
    expect(gridOfRole({ name: 'Manager', permissions: null, presetRole: 'manager' }, widened).financial).toEqual(['view', 'update']);
    expect(gridOfRole({ name: 'Marketing', permissions: { orders: ['view'] }, presetRole: 'manager' }, widened)).toEqual({ orders: ['view'] });
  });
});

describe('who may reply to customers by default (M9-T07)', () => {
  it('owner, admin, manager and call rep can send; the other desk roles can only read', () => {
    const defaults = defaultRolePermissions();
    for (const role of ['super_admin', 'admin', 'manager', 'sales_rep'] as const) expect(switchesOn(defaults[role])).toContain('message_customers');
    for (const role of ['accountant', 'inventory_manager', 'delivery_agent'] as const) expect(switchesOn(defaults[role])).not.toContain('message_customers');
  });
});

describe('permission grids', () => {
  it('union keeps every action any grid gives, without repeats', () => {
    const union = unionPermissions([{ orders: ['view', 'update'], gl: ['view'] }, { orders: ['view', 'assign'] }, null, undefined]);
    expect(union.orders.sort()).toEqual(['assign', 'update', 'view']);
    expect(union.gl).toEqual(['view']);
    expect(unionPermissions([])).toEqual({});
  });

  it('the catalog holds every cell of the default matrix for all seven roles', () => {
    for (const grid of Object.values(defaultRolePermissions())) {
      for (const [resource, actions] of Object.entries(grid as Record<string, string[]>)) {
        expect(PERMISSION_CATALOG).toHaveProperty(resource);
        for (const a of actions) expect(PERMISSION_CATALOG[resource]).toContain(a);
      }
    }
  });
});
