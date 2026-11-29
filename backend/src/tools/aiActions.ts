import { z } from 'zod';
import { AiActionStatus } from '@prisma/client';
import { defineTool, registerToolDef, ToolContext } from './registry';
import { confirm, getAction, listActions, reject } from '../services/aiActionService';

/**
 * M12-T09: the four tools an agent uses to follow and settle its proposals (R5). They carry `settles`, so the confirm gate never holds
 * them (a confirm must not make a new proposal) and the access check is: confirm and reject for an Admin agent only; list and status
 * for any key, which sees only its own actions unless it is an Admin agent. They are not write tools of the data kind, so they have no
 * preview or stale key. Each call still writes an audit row.
 */

const actionId = z.string().uuid().describe('The actionId a write tool returned when it proposed the change.');
const isAdminAgent = (ctx: ToolContext) => ctx.access?.confirm?.admin === true;

registerToolDef(defineTool({
  name: 'ai_action_list',
  description:
    'List changes that were proposed and wait for a confirm. An Admin agent sees every proposed change of the company; any other key sees only its own. ' +
    'Input: optional status (proposed, confirmed, done, rejected, expired, failed; default proposed) and limit (1 to 200, default 50). ' +
    'Each entry has actionId, tool, status, summary, before, after, agent, times and reason.',
  input: z.object({ status: z.nativeEnum(AiActionStatus).optional(), limit: z.number().int().min(1).max(200).optional() }),
  settles: 'any',
  allowedChannels: ['mcp'],
  handler: async (input, ctx) => ({
    actions: await listActions(ctx.tenantId, {
      status: input.status ?? 'proposed',
      limit: input.limit,
      ...(isAdminAgent(ctx) ? {} : { proposerId: ctx.actorId }),
    }),
  }),
}));

registerToolDef(defineTool({
  name: 'ai_action_status',
  description:
    'Read one proposed change: its status (proposed, confirmed, done, rejected, expired, failed) and, when it was rejected or failed, the reason. ' +
    'A key sees its own changes; an Admin agent sees any change of the company. Input: actionId.',
  input: z.object({ actionId }),
  settles: 'any',
  allowedChannels: ['mcp'],
  handler: async (input, ctx, trace) => {
    trace.resourceId = input.actionId;
    return getAction(ctx.tenantId, input.actionId, isAdminAgent(ctx) ? {} : { proposerId: ctx.actorId });
  },
}));

registerToolDef(defineTool({
  name: 'ai_action_confirm',
  description:
    'Confirm a proposed change and run it. Only an Admin agent can use this, and only after the owner said yes in the chat to the exact change shown in the preview. ' +
    'It confirms any change of the company, money included, once. If the data changed since the proposal it fails with "This changed. Review again." and the change must be proposed again. ' +
    'Input: actionId. Returns done or failed (with the reason) and the tool result.',
  input: z.object({ actionId }),
  kind: 'write',
  settles: 'admin',
  allowedChannels: ['mcp'],
  handler: async (input, ctx, trace) => {
    trace.resourceId = input.actionId;
    trace.before = { status: 'proposed' };
    const result = await confirm(ctx.tenantId, input.actionId, { id: ctx.actorId, channel: 'mcp' });
    trace.after = { status: result.status, ...(result.reason && { reason: result.reason }) };
    return result;
  },
}));

registerToolDef(defineTool({
  name: 'ai_action_reject',
  description:
    'Reject a proposed change so it never runs. Only an Admin agent can use this. Input: actionId and an optional reason (the agent that proposed it reads the reason with ai_action_status).',
  input: z.object({ actionId, reason: z.string().trim().max(500).optional() }),
  kind: 'write',
  settles: 'admin',
  allowedChannels: ['mcp'],
  handler: async (input, ctx, trace) => {
    trace.resourceId = input.actionId;
    trace.before = { status: 'proposed' };
    const result = await reject(ctx.tenantId, input.actionId, { id: ctx.actorId, channel: 'mcp' }, input.reason);
    trace.after = { status: result.status, ...(input.reason && { reason: input.reason }) };
    return result;
  },
}));
