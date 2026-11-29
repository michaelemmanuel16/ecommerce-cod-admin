import { AiActionStatus } from '@prisma/client';
import { AppError } from '../middleware/errorHandler';
import { TOOL_PERMISSIONS, ToolName } from '../config/toolPermissions';
import { splitCell } from '../config/roleToolRules';
import { runInTenant } from '../utils/tenantContext';
import { hasPermission } from './permissionService';
import { ActionView, confirm, ConfirmResult, getAction, listActions, reject } from './aiActionService';
import '../tools'; // the tool names, so an action's tool has a permission cell

/**
 * M12-T11: the app side of AiActions (the Inbox). The person needs the permission cell of the action's tool, the one the app's own route for
 * that change checks. The service that runs the change (aiActionService.confirm) does not check who asks; this file does, for the routes.
 */

export const CONFIRM_ALL_LIMIT = 50;

export interface Person { id: number; role: string }

const cellOf = (tool: string): [string, string] | null => (tool in TOOL_PERMISSIONS ? splitCell(TOOL_PERMISSIONS[tool as ToolName]) : null);

/** Does the person hold the permission cell of this tool? An unknown tool is nobody's. */
async function mayDecide(person: Person, tool: string): Promise<boolean> {
  const cell = cellOf(tool);
  return cell !== null && hasPermission(person, cell[0], cell[1]);
}

/** The actions of the tenant, limited to those the person may confirm (the Inbox lists only these). */
export async function listForPerson(tenantId: string, person: Person, q: { status?: AiActionStatus; limit?: number }): Promise<ActionView[]> {
  const rows = await listActions(tenantId, q);
  const tools = [...new Set(rows.map((r) => r.tool))];
  const allowed = new Set((await Promise.all(tools.map(async (t) => ((await mayDecide(person, t)) ? t : null)))).filter((t): t is string => t !== null));
  return rows.filter((r) => allowed.has(r.tool));
}

/** The action, after a 404 for a missing one (or another tenant's) and a 403 for a person without the tool's permission. */
async function actionFor(tenantId: string, person: Person, actionId: string): Promise<ActionView> {
  const action = await getAction(tenantId, actionId);
  if (!(await mayDecide(person, action.tool))) throw new AppError('You do not have permission to decide this change.', 403);
  return action;
}

export async function confirmOne(tenantId: string, person: Person, actionId: string): Promise<ConfirmResult> {
  await actionFor(tenantId, person, actionId);
  return confirm(tenantId, actionId, { id: person.id, channel: 'app' });
}

export async function rejectOne(tenantId: string, person: Person, actionId: string, reason?: string) {
  await actionFor(tenantId, person, actionId);
  return reject(tenantId, actionId, { id: person.id, channel: 'app' }, reason);
}

export interface ConfirmAllResult {
  done: Array<{ actionId: string; summary: string | null }>;
  failed: Array<{ actionId: string; summary: string | null; reason: string }>;
  /** How many more the person may confirm and are still waiting; the screen offers "Confirm the next 50". */
  remaining: number;
}

/**
 * Confirm the oldest waiting actions the person may confirm, at most 50 per request, one after the other (each handler has its own
 * transaction). An action that fails is listed with its reason and the others still run. Actions the person has no permission for are
 * not touched and not counted.
 */
export async function confirmAll(tenantId: string, person: Person): Promise<ConfirmAllResult> {
  return runInTenant(tenantId, async () => {
    const waiting = await listForPerson(tenantId, person, { status: 'proposed', limit: 200 });
    const batch = waiting.slice(0, CONFIRM_ALL_LIMIT);
    const result: ConfirmAllResult = { done: [], failed: [], remaining: waiting.length - batch.length };
    for (const action of batch) {
      try {
        const res = await confirm(tenantId, action.actionId, { id: person.id, channel: 'app' });
        if (res.status === 'done') result.done.push({ actionId: action.actionId, summary: action.summary });
        else result.failed.push({ actionId: action.actionId, summary: action.summary, reason: res.reason ?? 'The change failed.' });
      } catch (err) {
        // Handled by someone else a moment ago, or expired: listed, never stops the rest
        result.failed.push({ actionId: action.actionId, summary: action.summary, reason: err instanceof AppError ? err.message : 'The change failed.' });
      }
    }
    return result;
  });
}
