import { switchKeyOfTool } from '../config/roleToolRules';

let locked: Promise<Set<string>> | undefined;

/**
 * M12-T03 / T11b: the write switches that stay on "Needs confirm": a switch with a money or destructive tool. Read from the tools
 * themselves (ToolDef.money, ToolDef.destructive), never from a second list. The refusal in `setConfirmFree` and the role view the
 * screen draws its locked toggles from both use this one answer.
 */
export function lockedSwitchKeys(): Promise<Set<string>> {
  // The tool registry is fixed once loaded, so the answer is read once. A failed load is not kept.
  locked ??= loadLockedSwitchKeys().catch((err) => {
    locked = undefined;
    throw err;
  });
  return locked;
}

async function loadLockedSwitchKeys(): Promise<Set<string>> {
  // Loaded here, not at the top: the tool files import services, and the role services must not be part of that cycle.
  const [{ listTools }] = await Promise.all([import('../tools/registry'), import('../tools')]);
  return new Set(listTools().filter((t) => t.kind === 'write' && !t.settles && (t.money || t.destructive)).map((t) => switchKeyOfTool(t.name)).filter((k): k is string => k !== null));
}
