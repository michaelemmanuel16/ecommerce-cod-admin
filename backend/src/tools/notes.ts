import { z } from 'zod';
import { defineTool, registerToolDef, ToolContext } from './registry';
import { NOTE_SUBJECT_TYPES, assertSubjectVisible } from '../services/inbox/subjectAccess';
import { assertAssignable, assertDueAtValid, createReminder } from '../services/reminderService';
import { andList } from './previewText';
import { COMMENT_MAX_LENGTH, addComment, mentionedNames } from '../services/threadService';
import { AppError } from '../middleware/errorHandler';
import { getStoreTimeZone } from '../services/kpi/dates';
import { idField, requesterOf } from './shared';

/**
 * M12-T04: the two notes tools. Not money, not destructive: a Call rep key may have them on its no-confirm list.
 * Both go through the services the app routes use (reminderService, threadService).
 */

const subjectType = z.enum(NOTE_SUBJECT_TYPES);

/** True when the check passes, false when it refuses (an AppError); any other error is thrown again. */
const visible = (check: Promise<unknown>): Promise<boolean> => check.then(() => true, (err) => { if (err instanceof AppError) return false; throw err; });

/** Can the caller still open the record? A record that was deleted, or hidden from the caller, since the proposal makes the stale key differ. */
async function subjectOpen(type: (typeof NOTE_SUBJECT_TYPES)[number] | undefined, subjectId: number | undefined, ctx: ToolContext): Promise<boolean | null> {
  if (!type || !subjectId) return null;
  return visible(assertSubjectVisible(type, subjectId, requesterOf(ctx)));
}

/** "2 Dec 2026, 09:00" in the store's time zone. */
const dueText = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: getStoreTimeZone(), day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

const personActive = (id: number) => visible(assertAssignable(id));

registerToolDef(defineTool({
  name: 'reminder_create',
  description:
    'Set a reminder: a note with a due time for one person, sent through the inbox when it falls due. Input: note (1 to 1000 characters), ' +
    'dueAt (ISO date and time with offset, in the future and at most one year ahead), assignedToId (the id of an active staff member; ' +
    'an AI agent cannot receive it), optional subjectType (order, customer, payout or product) with subjectId to link it to a record.',
  input: z.object({
    note: z.string().trim().min(1).max(1000),
    dueAt: z.string().datetime({ offset: true }),
    assignedToId: idField,
    subjectType: subjectType.optional(),
    subjectId: idField.optional(),
  }).refine((b) => (b.subjectType === undefined) === (b.subjectId === undefined), { message: 'Send both subjectType and subjectId, or neither' }),
  kind: 'write',
  preview: async (input, ctx) => {
    assertDueAtValid(new Date(input.dueAt));
    const person = await assertAssignable(input.assignedToId);
    if (input.subjectType && input.subjectId) await assertSubjectVisible(input.subjectType, input.subjectId, requesterOf(ctx));
    const about = input.subjectType && input.subjectId ? ` about ${input.subjectType} ${input.subjectId}` : '';
    return {
      summary: `Remind ${person.name} on ${dueText(input.dueAt)}${about}: "${input.note}".`,
      after: { assignedTo: person.name, dueAt: dueText(input.dueAt), note: input.note },
    };
  },
  // A create-type tool: its targets are the person and the record it points at, and whether each can still receive it.
  staleKey: async (input, ctx) => ({
    assignedToId: input.assignedToId, personActive: await personActive(input.assignedToId),
    subjectType: input.subjectType ?? null, subjectId: input.subjectId ?? null, subjectOpen: await subjectOpen(input.subjectType, input.subjectId, ctx),
  }),
  handler: async (input, ctx, trace) => {
    const reminder = await createReminder(
      { note: input.note, dueAt: new Date(input.dueAt), assignedToId: input.assignedToId, subjectType: input.subjectType, subjectId: input.subjectId },
      requesterOf(ctx),
    );
    trace.resourceId = String(reminder.id);
    trace.after = { reminderId: reminder.id, assignedToId: reminder.assignedToId, dueAt: reminder.dueAt, note: reminder.note, status: reminder.status };
    return { reminderId: reminder.id, assignedToId: reminder.assignedToId, dueAt: reminder.dueAt, status: reminder.status };
  },
}));

registerToolDef(defineTool({
  name: 'comment_add',
  description:
    'Add a comment to the thread of an order, customer, payout or product (the team sees it on that record, and mentioned people get a notice). ' +
    `Input: subjectType (order, customer, payout or product), subjectId, body (1 to ${COMMENT_MAX_LENGTH} characters), optional parentId (reply to a comment) and mentionIds (up to 50 staff ids).`,
  input: z.object({
    subjectType,
    subjectId: idField,
    body: z.string().min(1).max(COMMENT_MAX_LENGTH),
    parentId: idField.optional(),
    mentionIds: z.array(idField).max(50).optional(),
  }),
  kind: 'write',
  preview: async (input, ctx) => {
    if (input.body.trim().length === 0) throw new AppError('Write a comment', 400);
    await assertSubjectVisible(input.subjectType, input.subjectId, requesterOf(ctx));
    // The confirmer sees who gets a notice (the notice carries the comment text)
    const notified = await mentionedNames(input.subjectType, input.subjectId, [...new Set(input.mentionIds ?? [])]);
    return {
      summary: `Add a comment on ${input.subjectType} ${input.subjectId}: "${input.body.length > 120 ? `${input.body.slice(0, 120)}...` : input.body}"` +
        (notified.length ? ` It notifies ${andList(notified)}.` : ''),
      after: notified.length ? { comment: input.body, notifies: notified } : { comment: input.body },
    };
  },
  staleKey: async (input, ctx) => ({
    subjectType: input.subjectType, subjectId: input.subjectId, parentId: input.parentId ?? null, subjectOpen: await subjectOpen(input.subjectType, input.subjectId, ctx),
  }),
  handler: async (input, ctx, trace) => {
    const { comment } = await addComment(
      input.subjectType, input.subjectId,
      { body: input.body, parentId: input.parentId, mentionIds: input.mentionIds },
      requesterOf(ctx),
    );
    trace.resourceId = String(comment.id);
    trace.after = { commentId: comment.id, subjectType: input.subjectType, subjectId: input.subjectId, body: input.body, mentionIds: input.mentionIds ?? [] };
    return { commentId: comment.id, subjectType: input.subjectType, subjectId: input.subjectId };
  },
}));
