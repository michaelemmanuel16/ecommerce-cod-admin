import { switchKeyOfTool } from './roleToolRules';
import type { ToolName } from './toolPermissions';

/**
 * M12-T03: the one rule for "does this write wait for a confirm". The runTool gate calls it; no tool has gate code.
 *  - An Admin agent (key role is the seeded Owner or Admin role) always proposes first (R5): the owner sees the exact change in chat.
 *  - Any other role proposes, unless the tool's switch is on the role's no-confirm list and the tool is neither money nor destructive.
 *    The lock comes from ToolDef.money and ToolDef.destructive, so a stored list can never free a money tool.
 */
export function needsConfirm(
  def: { name: ToolName; money: boolean; destructive: boolean; moneyFields?: readonly string[]; confirmFields?: readonly string[] },
  confirm: { admin: boolean; free: readonly string[] },
  input?: unknown,
): boolean {
  if (confirm.admin) return true;
  if (def.destructive) return true;
  // An input that sets one of the tool's `confirmFields` waits for a confirm, whatever the role's switch says
  if (setsAny(def.confirmFields, input)) return true;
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
export function movesMoney(def: { money: boolean; moneyFields?: readonly string[]; confirmFields?: readonly string[] }, input: unknown): boolean {
  if (setsAny(def.confirmFields, input)) return true;
  if (!def.money) return false;
  if (!def.moneyFields) return true;
  // No input to look at (a static check of the tool): treat it as a money edit
  if (input === undefined) return true;
  return setsAny(def.moneyFields, input);
}

/**
 * Does the input set one of these fields? With no fields listed: no. With no input to look at (a static check of the tool): yes,
 * so a field that must be confirmed is never skipped for lack of a look.
 */
function setsAny(fields: readonly string[] | undefined, input: unknown): boolean {
  if (!fields) return false;
  if (input === undefined) return true;
  const set = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return fields.some((f) => set[f] !== undefined);
}
