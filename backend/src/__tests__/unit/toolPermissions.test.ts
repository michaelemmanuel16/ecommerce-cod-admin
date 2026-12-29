import { describe, it, expect } from '@jest/globals';
import { TOOL_PERMISSIONS } from '../../config/toolPermissions';
import { DEFAULT_ROLES, LEGACY_MCP_ROLE_NAME } from '../../config/defaultRoles';
import { listTools } from '../../tools/registry';
import '../../tools';

describe('TOOL_PERMISSIONS', () => {
  const registered = () => listTools().map((t) => t.name);

  it('has a permission cell for each registry tool (15 read tools plus the M12 write tools of batches 1 and 2 the 4 AiAction tools and the 6 of lane C), and no extras', () => {
    const tools = registered();
    expect(tools).toEqual(expect.arrayContaining(['comment_add', 'reminder_create', 'expense_add', 'stock_adjust', 'stock_transfer', 'stock_allocate', 'ai_action_list', 'ai_action_status', 'ai_action_confirm', 'ai_action_reject', 'shipment_create', 'shipment_receive', 'order_update', 'order_assign', 'collection_verify', 'deposit_create']));
    expect(Object.keys(TOOL_PERMISSIONS).sort()).toEqual([...tools].sort());
    for (const cell of Object.values(TOOL_PERMISSIONS)) expect(cell).toMatch(/^[a-z_]+:[a-z_]+$/);
  });

  it('default roles are the 9 expected and only list known tools', () => {
    expect(DEFAULT_ROLES.map((r) => r.name)).toEqual([
      'Owner', 'Call rep', 'Delivery', 'Finance clerk', 'Marketing', 'Stock keeper', 'Admin', 'Manager', LEGACY_MCP_ROLE_NAME,
    ]);
    // Only the system role keeps a list of registry tool names; the others' switches come from their grid (M6-T04)
    for (const role of DEFAULT_ROLES) {
      if (role.isSystem) for (const tool of role.tools ?? []) expect(TOOL_PERMISSIONS).toHaveProperty(tool);
      else expect(role.tools).toBeUndefined();
    }
    const legacy = DEFAULT_ROLES.find((r) => r.name === LEGACY_MCP_ROLE_NAME)!;
    expect(legacy.isSystem).toBe(true);
    // The 14 tools old keys were issued with: a tool added later never reaches the Legacy role
    expect(legacy.tools).toHaveLength(14);
    expect(legacy.tools).not.toContain('partner_payout_record');
    expect(legacy.tools).not.toContain('partner_payout_line_link');
    for (const t of ['comment_add', 'reminder_create', 'expense_add', 'stock_adjust', 'stock_transfer', 'stock_allocate']) expect(legacy.tools).not.toContain(t);
  });
});
