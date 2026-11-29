import { describe, it, expect } from '@jest/globals';
import { TOOL_PERMISSIONS } from '../../config/toolPermissions';
import { DEFAULT_ROLES, LEGACY_MCP_ROLE_NAME } from '../../config/defaultRoles';
import { listTools } from '../../tools/registry';
import '../../tools';

describe('TOOL_PERMISSIONS', () => {
  const registered = () => listTools().map((t) => t.name);

  it('has a permission cell for each of the 19 registry tools (15 + the 4 AiAction tools), and no extras but the M12 tools T04 has yet to register', () => {
    const tools = registered();
    expect(tools).toHaveLength(19);
    expect(Object.keys(TOOL_PERMISSIONS).sort()).toEqual([...tools, 'comment_add', 'reminder_create'].sort());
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
  });
});
