import { switchKeyOfTool } from './roleToolRules';
import type { ToolName } from './toolPermissions';

/**
 * M12-T03: the one rule for "does this write wait for a confirm". The runTool gate calls it; no tool has gate code.
 *  - An Admin agent (key role is the seeded Owner or Admin role) always proposes first (R5): the owner sees the exact change in chat.
 *  - Any other role proposes, unless the tool's switch is on the role's no-confirm list and the tool is neither money nor destructive.
 *    The lock comes from ToolDef.money and ToolDef.destructive, so a stored list can never free a money tool.
 */
export function needsConfirm(
  def: { name: ToolName; money: boolean; destructive: boolean; moneyFields?: readonly string[] },
  confirm: { admin: boolean; free: readonly string[] },
  input?: unknown,
): boolean {
  if (confirm.admin) return true;
  if (def.destructive) return true;
  // D10: a tool with `moneyFields` is a money tool only when the input sets one of them; any other edit runs at once for a non-admin role.
  if (def.moneyFields) return movesMoney(def, input);
  if (def.money) return true;
  return !confirmFreeFor(def, confirm);
}

const confirmFreeFor = (def: { name: ToolName }, confirm: { free: readonly string[] }) => {
  const key = switchKeyOfTool(def.name);
  return key !== null && confirm.free.includes(key);
};

/**
 * D10: does this call move money? A plain money tool always does. A tool with `moneyFields` does only when the input sets one of them.
 * The confirm gate and Confirm all (F11) both read this, so there is no second list of money fields.
 */
export function movesMoney(def: { money: boolean; moneyFields?: readonly string[] }, input: unknown): boolean {
  if (!def.money) return false;
  if (!def.moneyFields) return true;
  // No input to look at (a static check of the tool): treat it as a money edit
  if (input === undefined) return true;
  const set = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return def.moneyFields.some((f) => set[f] !== undefined);
}
