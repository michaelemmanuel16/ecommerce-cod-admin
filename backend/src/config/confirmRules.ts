import { switchKeyOfTool } from './roleToolRules';
import type { ToolName } from './toolPermissions';

/**
 * M12-T03: the one rule for "does this write wait for a confirm". The runTool gate calls it; no tool has gate code.
 *  - An Admin agent (key role is the seeded Owner or Admin role) always proposes first (R5): the owner sees the exact change in chat.
 *  - Any other role proposes, unless the tool's switch is on the role's no-confirm list and the tool is neither money nor destructive.
 *    The lock comes from ToolDef.money and ToolDef.destructive, so a stored list can never free a money tool.
 */
export function needsConfirm(def: { name: ToolName; money: boolean; destructive: boolean }, confirm: { admin: boolean; free: readonly string[] }): boolean {
  if (confirm.admin) return true;
  if (def.money || def.destructive) return true;
  const key = switchKeyOfTool(def.name);
  return key === null || !confirm.free.includes(key);
}
