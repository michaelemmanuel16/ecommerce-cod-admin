import { z, ZodTypeAny } from 'zod';
import { TOOL_PERMISSIONS, ToolName } from '../config/toolPermissions';
import { AppError } from '../middleware/errorHandler';
import type { AuditChannel, UserKind } from '@prisma/client';
import { auditService, ToolCallStatus } from '../services/auditService';
import { AccessFacts, loadAccessFacts, permittedCells } from '../services/toolAccessService';
import { createProposalCapped, isConfirmedFor, MAX_OPEN_PROPOSALS } from '../services/aiActionStore';
import { needsConfirm } from '../config/confirmRules';
import { announceProposal } from '../services/aiActionInbox';
import * as Money from '../utils/money';
import { runInTenant } from '../utils/tenantContext';
import logger from '../utils/logger';
import { formatIssues } from './shared';
import { moneyFormatter, plainPreview } from './previewText';

/**
 * M2-T04: the tool registry. Every action by a person, an AI agent, a partner or the system goes
 * through runTool(), which gives one path for validation, access check, tenant context and audit.
 *
 * Tool files live in src/tools/ and may not import the Prisma client (ESLint, see .eslintrc.json):
 * they call service methods. Only files in src/tools/ may call registerToolDef (a test scans for it).
 */

/** Bump when a tool name, input schema or permission changes. */
export const REGISTRY_VERSION = '2026.12.3';

export type ToolKind = 'read' | 'write';

export interface ToolContext {
  tenantId: string;
  actorId: number;
  actorKind: UserKind;
  roleId: number | null;
  channel: AuditChannel;
  /** The actor's base role and the role's tool list, when the caller already holds them (the MCP key cache). Otherwise runTool loads them. */
  access?: AccessFacts;
  /** The MCP key the call came with. A proposal stores it, so a revoked or expired key cannot have it confirmed (OV8). */
  keyId?: string;
  /**
   * Server-only (M12): set by aiActionService.confirm when it re-runs a stored proposal; it lets the write past the confirm gate.
   * Only code can set it, never tool input (input is a separate argument and zod drops unknown keys), and runTool still checks that
   * the AiAction is `confirmed` for this tool.
   */
  confirmedActionId?: string;
  /** Server-only (M12): the stale key saved with that AiAction. A handler may use it as the version the change was proposed on (order_update). */
  confirmedStaleKey?: unknown;
  /** Server-only (M12-T15): who confirmed the AiAction this re-run comes from. It goes in the audit row of the call (F13). */
  confirmer?: { id: number | null; channel: AuditChannel };
}

/** A handler fills this to put more in the audit row (write tools: the row before and after). */
export interface AuditTrace {
  before?: unknown;
  after?: unknown;
  resourceId?: string;
}

/** What a write would change, shown before it runs. `summary` is one plain sentence; before and after are the exact values. */
export interface ToolPreview {
  summary: string;
  before?: unknown;
  after?: unknown;
}

export interface ToolDef<S extends ZodTypeAny = ZodTypeAny, R = unknown> {
  name: ToolName;
  description: string;
  input: S;
  handler: (input: z.infer<S>, ctx: ToolContext, trace: AuditTrace) => Promise<R> | R;
  kind: ToolKind;
  /** Permission cell. Always TOOL_PERMISSIONS[name]; defineTool fills it. */
  permission: string;
  /** True when the output or effect carries money. */
  money: boolean;
  /** True when the effect deletes or moves records in a way that is hard to undo (stock moves, deletes). Like `money`, it locks the tool on "Needs confirm" for non-admin roles. */
  destructive: boolean;
  /**
   * D10: with `money: true`, the input fields that change money (order_update: totalAmount, discount). The tool needs a confirm (and is
   * skipped by Confirm all) only when the input sets one of them; any other edit runs at once for a non-admin role. The tool's switch
   * still cannot be freed. Read by `movesMoney` in confirmRules.ts, the one place for this rule.
   */
  moneyFields?: readonly string[];
  /**
   * Input fields that always wait for a confirm, even when the role's switch for the tool is free and the tool is not a money tool
   * (orders_update_status: collectedAmount changes the order's money, but plain status moves stay free). Read by `needsConfirm` and
   * `movesMoney` in confirmRules.ts, so Confirm all skips such a proposal as it does a money one.
   */
  confirmFields?: readonly string[];
  /**
   * M12: the exact change, computed with no write. Required on every write tool (a lint test checks it). Throw an AppError for a
   * change that cannot run (the caller sees the message and nothing is saved).
   */
  preview?: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolPreview> | ToolPreview;
  /**
   * M12 (OV10): the values the change depends on (for example the order's current status). Saved with the proposal and read again at
   * confirm; any difference fails the confirm with "This changed. Review again." A create-type tool returns its input's targets, not the whole preview.
   */
  staleKey?: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown> | unknown;
  /** Channels that may call the tool. Default: all. A call from any other channel is refused as "not available". */
  allowedChannels?: readonly AuditChannel[];
  /**
   * M12-T09: a tool that settles an AiAction (list, status, confirm, reject). It is never held by the confirm gate (a confirm must not
   * create a new proposal), so it needs no preview or stale key. The usual cell and role tool list checks still apply. 'any' = every key
   * (the handler shows a non-admin key only its own actions); 'admin' = an Admin agent only (also checked in `decide`, so the tool is
   * not listed for other keys). Only these four tools use it (a lint test lists them).
   */
  settles?: 'any' | 'admin';
  /** Only an Admin agent (a key with the Owner or Admin role) may call it, and only an owner or admin may confirm it in the app, on top of the permission cell. */
  adminOnly?: boolean;
}

/** What a tool file writes: the permission cell is not its choice, and the rest have defaults. */
export type ToolSpec<S extends ZodTypeAny, R> = Omit<ToolDef<S, R>, 'permission' | 'kind' | 'money' | 'destructive'> &
  Partial<Pick<ToolDef<S, R>, 'kind' | 'money' | 'destructive' | 'moneyFields' | 'confirmFields' | 'allowedChannels' | 'settles' | 'adminOnly'>>;

/** Build a ToolDef: the permission cell always comes from TOOL_PERMISSIONS. */
export function defineTool<S extends ZodTypeAny, R>(spec: ToolSpec<S, R>): ToolDef<S, R> {
  return {
    kind: 'read',
    money: false,
    destructive: false,
    // A write tool is offered to the MCP channel only until a tool says otherwise (chat and cards get writes in M12).
    ...(spec.kind === 'write' ? { allowedChannels: ['mcp'] as const } : {}),
    ...spec,
    permission: TOOL_PERMISSIONS[spec.name],
  };
}

const registry = new Map<ToolName, ToolDef>();

/** Add a tool to the registry. Call it only from src/tools/. */
export function registerToolDef(def: ToolDef<any, any>): void {
  if (registry.has(def.name)) throw new Error(`Tool "${def.name}" is already registered`);
  registry.set(def.name, def as ToolDef);
}

export function getTool(name: string): ToolDef | undefined {
  return registry.get(name as ToolName);
}

export function listTools(): ToolDef[] {
  return [...registry.values()];
}

export type ToolOutcome<R = unknown> =
  | { status: 'ok'; data: R }
  // M12: the write was saved as an AiAction and nothing ran yet. A person, or an Admin agent, confirms it by `actionId`.
  | { status: 'proposed'; actionId: string; preview: ToolPreview }
  | { status: Exclude<ToolCallStatus, 'ok' | 'proposed'>; error: string; issues?: z.ZodIssue[] };

export type ToolResult<R = unknown> = ToolOutcome<R> & { durationMs: number };

const GENERIC_ERROR = 'The tool failed. Try again or contact support.';

type Denial = { shown: string; detail: string };

/** The channel part of the access decision. It needs no lookup, so runTool checks it before it reads the input. */
function channelDenial(def: ToolDef, channel: AuditChannel): Denial | null {
  if (def.allowedChannels && !def.allowedChannels.includes(channel)) {
    return { shown: `The tool ${def.name} is not available from ${channel}.`, detail: `channel ${channel} not allowed` };
  }
  return null;
}

/**
 * The one access decision: the stricter of the actor's base role and the role's tool list, on top of the channel.
 * Pure: the lookups are done by the caller (see accessOf).
 */
function decide(def: ToolDef, channel: AuditChannel, facts: AccessFacts, permitted: ReadonlySet<string>): Denial | null {
  const byChannel = channelDenial(def, channel);
  if (byChannel) return byChannel;
  if (!permitted.has(def.permission)) return { shown: 'You do not have permission to use this tool.', detail: `missing permission ${def.permission}` };
  if (facts.roleTools !== null && !facts.roleTools.includes(def.name)) {
    return { shown: 'Your role does not include this tool.', detail: `the role does not list ${def.name}` };
  }
  // M12-T09: confirm and reject are for an Admin agent only, on top of the checks above
  if ((def.settles === 'admin' || def.adminOnly) && !facts.confirm?.admin) return { shown: 'Only an Admin agent can do this.', detail: `${def.name} is for an Admin agent` };
  return null;
}

/** Load what the decision needs for these tools, once. Run in the caller's tenant context. */
async function accessOf(ctx: ToolContext, defs: ToolDef[]) {
  const facts = ctx.access ?? (await loadAccessFacts(ctx.actorId, ctx.roleId));
  const permitted = await permittedCells(facts.baseRole, defs.map((d) => d.permission));
  return { facts, permitted };
}

/**
 * Access check: the reason when the actor may not run the tool (denial), plus the facts it read (the confirm gate needs them).
 * runTool uses it for every call. Run it in the caller's tenant context.
 */
async function checkToolAccess(def: ToolDef, ctx: ToolContext): Promise<{ denial: Denial | null; facts: AccessFacts }> {
  const { facts, permitted } = await accessOf(ctx, [def]);
  return { denial: decide(def, ctx.channel, facts, permitted), facts };
}

/**
 * The confirm gate (M12). A write tool called with a role (an MCP key) does not run when `needsConfirm` says so: the exact change
 * and its stale key are saved as an AiAction (proposed) and the caller gets the preview. A call with no role (internal callers, no key)
 * is not gated. Returns the proposal outcome, or null when the handler may run now.
 */
async function gate(def: ToolDef, input: unknown, rawInput: unknown, ctx: ToolContext, facts: AccessFacts, setActionId: (id: string) => void): Promise<ToolOutcome<never> | null> {
  if (def.kind !== 'write' || def.settles) return null;
  if (ctx.roleId === null || !facts.confirm) {
    // F3 (M12-T15): an MCP call always has a role. With none, or with no confirm facts, the write is refused, never run.
    if (ctx.channel === 'mcp') return { status: 'denied', error: 'This call cannot be checked for a confirm, so it was not run.' };
    return null; // internal callers (no key, no role) are not gated
  }
  if (ctx.confirmedActionId) {
    // A re-run by the confirm: only from an AiAction that is confirmed for this very tool.
    if (!(await isConfirmedFor(ctx.confirmedActionId, def.name))) return { status: 'denied', error: 'This change is not confirmed.' };
    setActionId(ctx.confirmedActionId);
    return null;
  }
  if (!needsConfirm(def, facts.confirm, input)) return null;
  if (!def.preview || !def.staleKey) throw new Error(`Write tool ${def.name} has no preview or stale key`);
  const [rawPreview, staleKey] = await Promise.all([def.preview(input, ctx), def.staleKey(input, ctx)]);
  // M12-T15 (B1): one place turns every preview into plain words (no ids, money with the currency sign), for the card and for the chat agent
  const previewJson = Money.plainJson(plainPreview(rawPreview, await moneyFormatter()));
  // F9: a key cannot pile up proposals without end (count and insert under one lock, so parallel calls cannot pass the cap)
  const saved = await createProposalCapped({
    tenantId: ctx.tenantId, tool: def.name, input: Money.plainJson(rawInput ?? {}), preview: previewJson, staleKey: Money.plainJson(staleKey),
    proposerId: ctx.actorId, keyId: ctx.keyId ?? null, roleId: ctx.roleId, channel: ctx.channel,
  });
  if (!saved) return { status: 'error', error: `This key has ${MAX_OPEN_PROPOSALS} changes waiting. Confirm or reject some first.` };
  setActionId(saved.id);
  // M12-T11 (R3, OV12): an action from a non-admin agent waits in the Inbox of the Owner, Admin and Manager role holders. An Admin agent's does not (the owner confirms in chat).
  if (!facts.confirm.admin) await announceProposal(ctx.tenantId, saved.id, { tool: def.name, preview: previewJson, proposerId: ctx.actorId });
  return { status: 'proposed', actionId: saved.id, preview: previewJson };
}

/** The tools this actor may run: tools/list uses it. One load of the actor's facts, then the decision for every tool in memory. */
export async function allowedTools(ctx: ToolContext, defs: ToolDef[] = listTools()): Promise<ToolDef[]> {
  const { facts, permitted } = await accessOf(ctx, defs);
  return defs.filter((def) => decide(def, ctx.channel, facts, permitted) === null);
}

/**
 * Status mapping:
 *  ok      handler returned
 *  invalid unknown tool, or input failed the zod schema (extra keys are dropped, so a planted tenantId never reaches the handler)
 *  denied  the actor's base role lacks the permission cell, the role's tool list excludes the tool, or the tool is
 *          not available on the call's channel (allowedChannels; the message says "not available")
 *  error   the handler threw (an AppError message is shown to the caller, any other message is hidden)
 *  proposed a write that needs a confirm (M12): saved as an AiAction, nothing ran. The audit row carries aiActionId.
 * Every call writes one audit row, also denied and invalid ones. If that write fails the failure is
 * logged and the result is still returned: the action itself already ran.
 */
export async function runTool<R = unknown>(tool: ToolDef<any, R> | ToolName, rawInput: unknown, ctx: ToolContext): Promise<ToolResult<R>> {
  const started = Date.now();
  const def = typeof tool === 'string' ? (getTool(tool) as ToolDef<any, R> | undefined) : tool;
  const name = typeof tool === 'string' ? tool : tool.name;

  return runInTenant(ctx.tenantId, async () => {
    const trace: AuditTrace = {};
    let detail: string | undefined;
    let aiActionId: string | undefined;

    const execute = async (): Promise<ToolOutcome<R>> => {
      if (!def) return { status: 'invalid', error: `Unknown tool "${name}"` };
      const wrongChannel = channelDenial(def, ctx.channel);
      if (wrongChannel) {
        detail = wrongChannel.detail;
        return { status: 'denied', error: wrongChannel.shown };
      }
      const parsed = def.input.safeParse(rawInput ?? {});
      if (!parsed.success) return { status: 'invalid', error: formatIssues(parsed.error), issues: parsed.error.issues };
      // M12-T15: the database cannot store U+0000 in text. Refuse it here with a plain message, for every tool, instead of a generic failure later.
      if (hasNullChar(parsed.data)) return { status: 'invalid', error: 'input: text cannot contain a null character' };
      let facts: AccessFacts;
      try {
        const checked = await checkToolAccess(def, ctx);
        if (checked.denial) {
          detail = checked.denial.detail;
          return { status: 'denied', error: checked.denial.shown };
        }
        facts = checked.facts;
      } catch (err) {
        // The permission lookup failed: never treat that as permission granted.
        detail = errorText(err);
        return { status: 'error', error: GENERIC_ERROR };
      }
      try {
        const held = await gate(def, parsed.data, rawInput, ctx, facts, (id) => { aiActionId = id; });
        if (held) return held as ToolOutcome<R>;
        return { status: 'ok', data: await def.handler(parsed.data, ctx, trace) };
      } catch (err) {
        detail = errorText(err);
        return { status: 'error', error: err instanceof AppError ? err.message : GENERIC_ERROR };
      }
    };

    const result = { ...(await execute()), durationMs: Date.now() - started };

    try {
      await auditService.record({
        tenantId: ctx.tenantId,
        actorId: ctx.actorId,
        actorKind: ctx.actorKind,
        channel: ctx.channel,
        roleId: ctx.roleId,
        action: 'tool_call',
        resource: 'tool',
        resourceId: name,
        tool: name,
        status: result.status,
        durationMs: result.durationMs,
        input: rawInput,
        aiActionId,
        before: trace.before,
        after: trace.after,
        metadata: {
          ...(def && { kind: def.kind, registryVersion: REGISTRY_VERSION }),
          ...(detail && { detail }),
          ...(trace.resourceId && { targetId: trace.resourceId }),
          ...(ctx.confirmer && { confirmerId: ctx.confirmer.id, confirmChannel: ctx.confirmer.channel }),
        },
      });
    } catch (err) {
      logger.error('[tools] failed to write the audit row', { tool: name, status: result.status, error: errorText(err) });
    }
    return result;
  });
}

/** True when a string anywhere in the value (or a key) holds a null character (U+0000). */
const hasNullChar = (v: unknown): boolean =>
  typeof v === 'string' ? v.includes('\u0000')
  : Array.isArray(v) ? v.some(hasNullChar)
  : v !== null && typeof v === 'object' ? Object.entries(v).some(([k, x]) => k.includes('\u0000') || hasNullChar(x))
  : false;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
