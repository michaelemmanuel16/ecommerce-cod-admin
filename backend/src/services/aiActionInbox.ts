import prisma from '../utils/prisma';
import logger from '../utils/logger';
import { fullName } from '../utils/nameUtils';
import { isPositionRole } from '../config/defaultRoles';
import { HUMAN_USERS_WHERE } from './systemUserService';
import { notify } from './inbox/inboxService';
import { pushInboxCounts } from './inbox/inboxRealtime';

/**
 * M12-T11: the Inbox side of an AiAction. A proposal from a non-admin agent puts one "AI action waiting" item in the Inbox of
 * each holder of the Owner, Admin and Manager roles (OV12: the roles the owner named, not every user with base role manager; the
 * Marketing role has base role manager and gets none). When the action ends (done, rejected, expired, failed) the items are done.
 * A problem here is logged and never fails the proposal or the confirm.
 */

const AI_ACTION_EVENT = 'ai_action_waiting';

const RECIPIENT_BASE_ROLES = ['super_admin', 'admin', 'manager'] as const;

/** The people who hold the seeded Owner, Admin or Manager role now (live assignment, active person). Call in the tenant's context. */
export async function waitingRecipients(): Promise<number[]> {
  const rows = await prisma.roleAssignment.findMany({
    where: {
      toDate: null,
      role: { isSystem: false, presetRole: { in: [...RECIPIENT_BASE_ROLES] } },
      holder: { isActive: true, ...HUMAN_USERS_WHERE },
    },
    select: { holderId: true, role: { select: { name: true, presetRole: true } } },
  });
  return [...new Set(rows.filter((r) => isPositionRole(r.role)).map((r) => r.holderId))];
}

/** Add the item for each recipient. Call in the tenant's context, after the proposal is saved. */
export async function announceProposal(
  tenantId: string,
  actionId: string,
  action: { tool: string; preview: { summary?: string; before?: unknown; after?: unknown }; proposerId: number },
): Promise<void> {
  try {
    const [recipients, agent] = await Promise.all([
      waitingRecipients(),
      prisma.user.findFirst({ where: { id: action.proposerId }, select: { firstName: true, lastName: true } }),
    ]);
    if (recipients.length === 0) return;
    const summary = action.preview.summary ?? action.tool;
    await notify({
      tenantId,
      event: AI_ACTION_EVENT,
      recipients,
      actorId: action.proposerId,
      title: 'AI action waiting',
      message: summary,
      data: {
        aiActionId: actionId, tool: action.tool, summary, before: action.preview.before ?? null, after: action.preview.after ?? null,
        agentName: agent ? fullName(agent) : null,
      },
    });
  } catch (error) {
    logger.error('[ai-action] could not put the action in the Inbox', { actionId, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Mark the Inbox items of these actions done (the action ended), and send each person's new counts. Call in the tenant's context. */
export async function resolveInboxItems(tenantId: string, actionIds: string[]): Promise<void> {
  if (actionIds.length === 0) return;
  try {
    const where = {
      type: AI_ACTION_EVENT, doneAt: null,
      OR: actionIds.map((id) => ({ data: { path: ['aiActionId'], equals: id } })),
    };
    const people = [...new Set((await prisma.notification.findMany({ where, select: { userId: true } })).map((n) => n.userId))];
    if (people.length === 0) return;
    const now = new Date();
    await prisma.notification.updateMany({ where, data: { doneAt: now, isRead: true, readAt: now, snoozedUntil: null } });
    await Promise.all(people.map((id) => pushInboxCounts(id, tenantId)));
  } catch (error) {
    logger.error('[ai-action] could not close the Inbox items', { actionIds, error: error instanceof Error ? error.message : String(error) });
  }
}
