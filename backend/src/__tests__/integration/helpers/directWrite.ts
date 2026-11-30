import { runTool, ToolContext } from '../../../tools/registry';
import { confirm } from '../../../services/aiActionService';
import { LEGACY_MCP_ROLE_NAME } from '../../../config/defaultRoles';
import { agentOf } from './aiAgent';

/**
 * M12-T15 (F3): a write tool called on the MCP channel with no role is refused, so a test that needs a write to run has two honest ways:
 *  - `legacyContext`: the key of the Legacy MCP role, which runs `orders_update_status` at once (D6);
 *  - `runConfirmed`: an Admin agent proposes and the change is confirmed, the real path for every other write.
 * One agent per tenant and role, made on first use (a test file's tenants are its own).
 */
const agents = new Map<string, ToolContext>();
let seq = 0;

async function agentContext(tenantId: string, roleName: string): Promise<ToolContext> {
  const key = `${tenantId}|${roleName}`;
  let ctx = agents.get(key);
  if (!ctx) {
    ctx = (await agentOf(tenantId, { slug: `direct-${Date.now().toString(36)}-${seq++}`, roleName })).ctx;
    agents.set(key, ctx);
  }
  return { ...ctx };
}

/** The context of a key with the Legacy MCP role (read tools of the old list and orders_update_status, no confirm). */
export const legacyContext = (tenantId: string, channel: ToolContext['channel'] = 'mcp') =>
  agentContext(tenantId, LEGACY_MCP_ROLE_NAME).then((ctx) => ({ ...ctx, channel }));

/** The context of an Admin agent (every call of a write tool is proposed). */
export const adminAgentContext = (tenantId: string) => agentContext(tenantId, 'Admin');

export type ConfirmedRun = { status: 'ok'; data: unknown } | { status: 'error' | 'denied' | 'invalid'; error: string };

/** Run a write as an Admin agent: it is proposed, then confirmed. A proposal that cannot be saved (the preview throws) comes back as the error. */
export async function runConfirmed(name: string, input: Record<string, unknown>, tenantId: string): Promise<ConfirmedRun> {
  const ctx = await adminAgentContext(tenantId);
  const res = await runTool(name as never, input, ctx);
  if (res.status !== 'proposed') return res.status === 'ok' ? { status: 'ok', data: res.data } : { status: res.status, error: res.error };
  const done = await confirm(tenantId, res.actionId, { id: ctx.actorId, channel: 'mcp' });
  return done.status === 'done' ? { status: 'ok', data: done.data } : { status: 'error', error: done.reason ?? 'failed' };
}
