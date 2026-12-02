import { AiAction, AiActionStatus, AuditChannel, Prisma } from '@prisma/client';
import prisma from '../utils/prisma';
import { AppError } from '../middleware/errorHandler';
import { getTenantId, runInTenant } from '../utils/tenantContext';
import * as Money from '../utils/money';
import logger from '../utils/logger';
import { fullName } from '../utils/nameUtils';
import { getTool, runTool, ToolContext } from '../tools/registry';
import { loadAccessFacts } from './toolAccessService';
import { STALE_REASON } from './aiActionStore';
import { resolveInboxItems } from './aiActionInbox';
import { AUDIT_RETENTION_DAYS } from './auditService';

/**
 * M12-T02: what happens to an AiAction after the gate in runTool saved it. States: proposed -> confirmed -> done | failed,
 * proposed -> rejected | expired. `failed` is final: a retry is a new proposal (OV9).
 *
 * Confirm runs the tool's own handler again with the stored input, as the agent that proposed it (its user, its role, channel mcp), through
 * runTool, so the access check and the audit row (before, after, aiActionId) are the ones every other call has. This service does not
 * decide who may confirm: the Inbox route and the MCP tool check that before they call it.
 */

const PROPOSED_TTL_MS = 24 * 60 * 60 * 1000;
const CONFIRMED_TTL_MS = 15 * 60 * 1000;

export { STALE_REASON };
export const STUCK_REASON = 'Stopped before it finished. It may have run. Check the record before you try again.';
const GENERIC_REASON = 'The change failed. Check the record before you try again.';

export interface Decider {
  /** The person or agent user who confirms or rejects. */
  id: number;
  /** Where the answer came from: the app (Inbox) or mcp (an Admin agent). */
  channel: AuditChannel;
}

export interface ConfirmResult {
  actionId: string;
  status: 'done' | 'failed';
  /** The tool's result when it is done. */
  data?: unknown;
  /** Why it failed. */
  reason?: string;
}

/** Same JSON whatever the key order. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, val) =>
  val && typeof val === 'object' && !Array.isArray(val)
    ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
    : val);

const findAction = async (id: string) => {
  const row = await prisma.aiAction.findFirst({ where: { id } });
  if (!row) throw new AppError('Action not found', 404);
  return row;
};

/** End a confirmed action as failed. Conditional: a sweep that got there first stays the answer. */
const fail = async (id: string, reason: string): Promise<ConfirmResult> => {
  await prisma.aiAction.updateMany({ where: { id, status: 'confirmed' }, data: { status: 'failed', reason, finishedAt: new Date() } });
  await resolveInboxItems(getTenantId() as string, [id]);
  return { actionId: id, status: 'failed', reason };
};

/**
 * Confirm a proposal and run it, once. Two confirms at once: one wins the conditional update proposed -> confirmed, the other gets 409.
 * A change that went stale, a revoked or expired key, a denied tool or a handler error ends as `failed` with the reason (no exception).
 */
export async function confirm(tenantId: string, actionId: string, by: Decider): Promise<ConfirmResult> {
  return runInTenant(tenantId, async () => {
    const row = await findAction(actionId);
    const now = new Date();
    const claimed = await prisma.aiAction.updateMany({
      where: { id: actionId, status: 'proposed', createdAt: { gte: new Date(now.getTime() - PROPOSED_TTL_MS) } },
      data: { status: 'confirmed', confirmedAt: now, confirmerId: by.id, confirmChannel: by.channel },
    });
    if (claimed.count === 0) {
      // Read again: a confirm that won a moment ago has moved it on. Still proposed means it is past 24 h and the sweep has not run yet.
      if ((await findAction(actionId)).status === 'proposed') {
        await prisma.aiAction.updateMany({ where: { id: actionId, status: 'proposed' }, data: { status: 'expired', finishedAt: now } });
        await resolveInboxItems(tenantId, [actionId]);
        throw new AppError('This request expired. Ask for it again.', 409, 'ACTION_EXPIRED');
      }
      throw new AppError('This action was already handled.', 409, 'ALREADY_HANDLED');
    }

    try {
      // The key must still be good, and the agent's access is read again now, not taken from the proposal (OV8).
      let roleId = row.roleId;
      if (row.keyId) {
        const key = await prisma.mcpApiKey.findFirst({ where: { id: row.keyId }, select: { revokedAt: true, expiresAt: true, userId: true, roleId: true } });
        if (!key || key.userId !== row.proposerId) return await fail(actionId, 'The key that asked for this change is no longer valid.');
        if (key.revokedAt) return await fail(actionId, 'The key that asked for this change was revoked.');
        if (key.expiresAt && key.expiresAt < now) return await fail(actionId, 'The key that asked for this change has expired.');
        roleId = key.roleId;
      }
      const agent = await prisma.user.findFirst({ where: { id: row.proposerId }, select: { isActive: true, kind: true } });
      if (!agent?.isActive) return await fail(actionId, 'The agent that asked for this change is deactivated.');

      const def = getTool(row.tool);
      if (!def?.staleKey) return await fail(actionId, 'This tool is not available any more.');
      const ctx: ToolContext = {
        tenantId, actorId: row.proposerId, actorKind: agent.kind, roleId, channel: row.channel,
        keyId: row.keyId ?? undefined, access: await loadAccessFacts(row.proposerId, roleId), confirmedActionId: actionId, confirmedStaleKey: row.staleKey, confirmer: { id: by.id, channel: by.channel },
      };

      const parsed = def.input.safeParse(row.input);
      if (!parsed.success) return await fail(actionId, GENERIC_REASON);
      // Data changed since the proposal: the stale key of now must equal the one saved.
      const nowKey = Money.plainJson(await def.staleKey(parsed.data, ctx));
      if (canon(nowKey) !== canon(row.staleKey)) return await fail(actionId, STALE_REASON);

      const res = await runTool(def, row.input, ctx);
      if (res.status !== 'ok') return await fail(actionId, res.status === 'proposed' ? GENERIC_REASON : res.error);
      await prisma.aiAction.updateMany({ where: { id: actionId, status: 'confirmed' }, data: { status: 'done', finishedAt: new Date() } });
      await resolveInboxItems(tenantId, [actionId]);
      return { actionId, status: 'done', data: res.data };
    } catch (err) {
      logger.error('[ai-action] confirm failed', { actionId, error: err instanceof Error ? err.message : String(err) });
      return fail(actionId, err instanceof AppError ? err.message : GENERIC_REASON);
    }
  });
}

/** Say no to a proposal. Only a proposed action can be rejected, once; the reason is kept for the agent to read. */
export async function reject(tenantId: string, actionId: string, by: Decider, reason?: string): Promise<{ actionId: string; status: 'rejected' }> {
  return runInTenant(tenantId, async () => {
    await findAction(actionId);
    const { count } = await prisma.aiAction.updateMany({
      where: { id: actionId, status: 'proposed' },
      data: { status: 'rejected', reason: reason?.trim() || null, confirmerId: by.id, confirmChannel: by.channel, finishedAt: new Date() },
    });
    if (count === 0) throw new AppError('This action was already handled.', 409, 'ALREADY_HANDLED');
    await resolveInboxItems(tenantId, [actionId]);
    return { actionId, status: 'rejected' as const };
  });
}

/**
 * The hourly sweep for the current tenant (call it inside the tenant's context): proposed for more than 24 h -> expired; confirmed for
 * more than 15 min (the server stopped between the claim and the end) -> done if its tool call audit row says ok, else failed; ended actions older than the audit retention are deleted. Returns how many of each.
 */
export async function expireAiActions(now: Date = new Date()): Promise<{ expired: number; stuck: number; purged: number }> {
  // The ids first, so the Inbox items of these actions can be closed after the update
  const lateWhere: Prisma.AiActionWhereInput = { status: 'proposed', createdAt: { lt: new Date(now.getTime() - PROPOSED_TTL_MS) } };
  const stuckWhere: Prisma.AiActionWhereInput = { status: 'confirmed', confirmedAt: { lt: new Date(now.getTime() - CONFIRMED_TTL_MS) } };
  const [lateIds, stuckIds] = await Promise.all([
    prisma.aiAction.findMany({ where: lateWhere, select: { id: true } }),
    prisma.aiAction.findMany({ where: stuckWhere, select: { id: true } }),
  ]);
  // A stuck action whose tool call audit row says `ok` did run (runTool writes that row only after the handler returned): it is done, never failed.
  // Without that row the handler may or may not have committed, so it ends as failed with a reason that says to check the record.
  const ran = stuckIds.length
    ? new Set((await prisma.auditLog.findMany({
      where: { aiActionId: { in: stuckIds.map((r) => r.id) }, metadata: { path: ['status'], equals: 'ok' } }, select: { aiActionId: true },
    })).map((a) => a.aiActionId))
    : new Set<string | null>();
  const ranIds = stuckIds.map((r) => r.id).filter((id) => ran.has(id));
  const failIds = stuckIds.map((r) => r.id).filter((id) => !ran.has(id));
  const [expired, stuckDone, stuckFailed] = await Promise.all([
    prisma.aiAction.updateMany({ where: lateWhere, data: { status: 'expired', finishedAt: now } }),
    prisma.aiAction.updateMany({ where: { ...stuckWhere, id: { in: ranIds } }, data: { status: 'done', finishedAt: now } }),
    prisma.aiAction.updateMany({ where: { ...stuckWhere, id: { in: failIds } }, data: { status: 'failed', reason: STUCK_REASON, finishedAt: now } }),
  ]);
  const tenantId = getTenantId();
  if (tenantId) await resolveInboxItems(tenantId, [...lateIds, ...stuckIds].map((r) => r.id));
  // F4: an action that ended is kept as long as the audit rows are, then deleted (the audit row's aiActionId is set to null)
  const purged = await prisma.aiAction.deleteMany({
    where: { status: { in: ['done', 'failed', 'rejected', 'expired'] }, createdAt: { lt: new Date(now.getTime() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000) } },
  });
  return { expired: expired.count, stuck: stuckDone.count + stuckFailed.count, purged: purged.count };
}

/** What a screen or an agent reads of an AiAction. The stored input and the stale key stay on the server. */
export interface ActionView {
  actionId: string;
  tool: string;
  status: AiActionStatus;
  summary: string | null;
  before: unknown;
  after: unknown;
  agent: { id: number; name: string | null };
  createdAt: Date;
  confirmedAt: Date | null;
  finishedAt: Date | null;
  /** Why it was rejected or failed. */
  reason: string | null;
}

async function present(rows: AiAction[]): Promise<ActionView[]> {
  const ids = [...new Set(rows.map((r) => r.proposerId))];
  const people = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } }) : [];
  const names = new Map(people.map((u) => [u.id, fullName(u)]));
  return rows.map((r) => {
    const preview = (r.preview ?? {}) as { summary?: string; before?: unknown; after?: unknown };
    return {
      actionId: r.id, tool: r.tool, status: r.status, summary: preview.summary ?? null, before: preview.before ?? null, after: preview.after ?? null,
      agent: { id: r.proposerId, name: names.get(r.proposerId) ?? null },
      createdAt: r.createdAt, confirmedAt: r.confirmedAt, finishedAt: r.finishedAt, reason: r.reason,
    };
  });
}

export const ACTION_STATUSES: readonly AiActionStatus[] = ['proposed', 'confirmed', 'done', 'rejected', 'expired', 'failed'];

/** Actions of the tenant, newest first (oldest first for `proposed`, the order a person works them). `proposerId` limits it to one agent's own. */
export async function listActions(tenantId: string, q: { status?: AiActionStatus; proposerId?: number; limit?: number }): Promise<ActionView[]> {
  return runInTenant(tenantId, async () => {
    const where: Prisma.AiActionWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.status === 'proposed' && { createdAt: { gte: new Date(Date.now() - PROPOSED_TTL_MS) } }),
      ...(q.proposerId !== undefined && { proposerId: q.proposerId }),
    };
    const rows = await prisma.aiAction.findMany({
      where, orderBy: { createdAt: q.status === 'proposed' ? 'asc' : 'desc' }, take: Math.min(Math.max(q.limit ?? 50, 1), 200),
    });
    return present(rows);
  });
}

/** The stored tool input of some actions (the app's Confirm all reads it to tell a money edit from a plain one). Not part of ActionView. */
export async function actionInputs(tenantId: string, ids: string[]): Promise<Map<string, unknown>> {
  return runInTenant(tenantId, async () => {
    const rows = await prisma.aiAction.findMany({ where: { id: { in: ids } }, select: { id: true, input: true } });
    return new Map(rows.map((r) => [r.id, r.input]));
  });
}

/** One action of the tenant (404 for another tenant's, and for another agent's when `proposerId` is given). */
export async function getAction(tenantId: string, actionId: string, scope: { proposerId?: number } = {}): Promise<ActionView> {
  return runInTenant(tenantId, async () => {
    const row = await prisma.aiAction.findFirst({ where: { id: actionId, ...(scope.proposerId !== undefined && { proposerId: scope.proposerId }) } });
    if (!row) throw new AppError('Action not found', 404);
    return (await present([row]))[0];
  });
}
