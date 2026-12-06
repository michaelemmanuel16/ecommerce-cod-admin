import { Notification, UserRole } from '@prisma/client';
import prisma from '../../utils/prisma';
import logger from '../../utils/logger';
import { runInTenant } from '../../utils/tenantContext';
import { getSocketInstance } from '../../utils/socketInstance';
import { emitNotification } from '../../sockets';
import { HUMAN_USERS_WHERE } from '../systemUserService';
import { sendBrandedEmail } from '../emailService';
import { BrandedEmailInput } from '../email/layout';
import { getFrontendUrl } from '../../utils/url';
import { getStoreTimeZone } from '../kpi/dates';
import { ChannelSet, getEventDef, isOwnerRole } from './inboxEvents';
import { getTenantChannels } from './inboxChannels';
import { pushInboxNew } from './inboxRealtime';
import { resolveChannelsFor } from './inboxPreferences';

/** Admins of the current tenant only (the scoped query adds tenantId); not the system user. The owner rule of the inbox. */
export const findTenantAdmins = () => prisma.user.findMany({
  where: { role: { in: ['admin', 'super_admin'] }, isActive: true, ...HUMAN_USERS_WHERE },
  select: { id: true },
});

export interface NotifyInput {
  tenantId: string;
  event: string;
  /** Overrides the event's default kind. */
  kind?: Notification['kind'];
  /** What the row is about: the UI links to it. */
  subject?: { type: string; id: number };
  /** Person ids, or 'owner' for the tenant admins. An empty list, or only deactivated people, goes to the owner. */
  recipients: number[] | 'owner';
  /** false: when every named person is deactivated or unknown, tell nobody instead of the owner (default true). */
  ownerFallback?: boolean;
  /** The person who did it. Never notified about their own action. */
  actorId?: number | null;
  title: string;
  message: string;
  data?: Record<string, unknown>;
  /** Why it happened (for example "Meta access expired"): shown as the Reason row in the email. Leave out when there is none. */
  reason?: string;
  /** The email's paragraph when it should differ from `message` (which the in-app bell shows). Gets the store name. */
  emailMessage?: (storeName: string | null) => string;
  /** Small grey line under the email's button. */
  emailNote?: string;
  /** Update the person's unread row of this event instead of adding a copy (a daily job). */
  refreshUnread?: boolean;
}

interface Person { id: number; role: UserRole; email: string; phoneNumber: string | null; firstName?: string | null }
const PERSON_SELECT = { id: true, role: true, email: true, phoneNumber: true, firstName: true } as const;

async function resolveRecipients(recipients: number[] | 'owner', actorId: number | null, ownerFallback = true): Promise<Person[]> {
  const ids = recipients === 'owner' ? [] : [...new Set(recipients)];
  const named = ids.filter((id) => id !== actorId);
  // Only the actor was named: nobody else to tell, and no owner fallback.
  if (ids.length > 0 && named.length === 0) return [];

  // Named ids that are not people (a 3PL company, the system user, an AI agent) are dropped: they get no inbox and do not
  // trigger the owner fallback. Only named people who are all deactivated (or unknown) fall back to the owner.
  const found = named.length > 0
    ? await prisma.user.findMany({ where: { id: { in: named } }, select: { ...PERSON_SELECT, kind: true, isActive: true } })
    : [];
  const nonPersonIds = new Set(found.filter((u) => u.kind !== HUMAN_USERS_WHERE.kind).map((u) => u.id));
  const active = found.filter((u) => u.kind === HUMAN_USERS_WHERE.kind && u.isActive).map(({ kind, isActive, ...p }) => p);
  if (active.length > 0) return active;
  if (named.length > 0 && named.every((id) => nonPersonIds.has(id))) return [];
  if (!ownerFallback && ids.length > 0) return [];

  const ownerIds = (await findTenantAdmins()).map((a) => a.id).filter((id) => id !== actorId);
  if (ownerIds.length === 0) return [];
  return prisma.user.findMany({ where: { id: { in: ownerIds } }, select: PERSON_SELECT });
}

/** Events whose email asks the person to do something: subject "Action needed: ...", red tag. */
const ACTION_EVENTS = new Set(['system_problem', 'queue_wait', 'no_assignee_available', 'overdue_collections', 'late_callback']);
/** Roles with no Inbox settings page: no "Email settings" link for them. */
const NO_SETTINGS_ROLES: readonly UserRole[] = ['sales_rep', 'delivery_agent'];

/** "5 Dec 2026, 05:00 GMT" in the given zone. */
export function formatEmailTime(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
}

/** What the email says about the store: looked up once per notify, shared by every recipient. */
interface EmailContext { storeName?: string | null; timeZone?: string; at?: Date }

/** The branded email for one inbox notification. */
export function inboxEmailContent(person: Pick<Person, 'role'> & { firstName?: string | null }, input: NotifyInput, ctx: EmailContext = {}): { subject: string; content: BrandedEmailInput } {
  const firstName = person.firstName?.trim();
  const details = [
    ctx.storeName ? { label: 'Store', value: ctx.storeName } : null,
    ctx.at ? { label: 'Time', value: formatEmailTime(ctx.at, ctx.timeZone || 'UTC') } : null,
    input.reason ? { label: 'Reason', value: input.reason } : null,
  ].filter((d): d is { label: string; value: string } => d !== null);
  const action = ACTION_EVENTS.has(input.event);
  const isConnection = input.event === 'system_problem';
  return {
    subject: action ? `Action needed: ${input.title}` : input.title,
    content: {
      title: input.title,
      tag: action ? 'Action needed' : undefined,
      // No first name on file: the greeting is left out.
      greeting: firstName ? `Hi ${firstName},` : undefined,
      paragraphs: [input.emailMessage ? input.emailMessage(ctx.storeName ?? null) : input.message],
      details: details.length ? details : undefined,
      // A connection problem opens Connections; everything else opens the Inbox.
      button: isConnection
        ? { label: 'Open Connections', url: `${getFrontendUrl()}/connections` }
        : { label: 'Open in CodAdmin', url: `${getFrontendUrl()}${person.role === 'sales_rep' ? '/rep/inbox' : '/inbox'}` },
      note: input.emailNote,
      linkFallback: !action,
      reason: 'you have email alerts turned on in CodAdmin',
      showSettingsLink: !NO_SETTINGS_ROLES.includes(person.role),
    },
  };
}

/** Send the external copies. Each failure is logged and never reaches the caller. */
async function sendExternal(person: Person, channels: ChannelSet, input: NotifyInput, available: Awaited<ReturnType<typeof getTenantChannels>>, ctx: EmailContext): Promise<void> {
  const jobs: Array<[string, () => Promise<unknown>]> = [];
  if (channels.email && available.email.available && person.email) {
    const { subject, content } = inboxEmailContent(person, input, ctx);
    jobs.push(['email', () => sendBrandedEmail(person.email, subject, content)]);
  }
  await Promise.all(jobs.map(async ([channel, send]) => {
    try {
      await send();
    } catch (error) {
      logger.warn('Inbox: external notification failed', {
        event: input.event, userId: person.id, channel, error: error instanceof Error ? error.message : String(error),
      });
    }
  }));
}

async function writeRow(person: Person, input: NotifyInput, kind: Notification['kind']): Promise<Notification> {
  const data = input.data ?? {};
  if (input.refreshUnread) {
    const unread = await prisma.notification.findFirst({
      where: { userId: person.id, type: input.event, isRead: false, doneAt: null },
      select: { id: true },
    });
    if (unread) {
      return prisma.notification.update({
        where: { id: unread.id },
        data: {
          title: input.title, message: input.message, data: data as object, createdAt: new Date(),
          subjectType: input.subject?.type ?? null, subjectId: input.subject?.id ?? null,
        },
      });
    }
  }
  return prisma.notification.create({
    data: {
      tenantId: input.tenantId,
      userId: person.id,
      type: input.event,
      kind,
      title: input.title,
      message: input.message,
      data: data as object,
      subjectType: input.subject?.type ?? null,
      subjectId: input.subject?.id ?? null,
      actorId: input.actorId ?? null,
    },
  });
}

/**
 * The one way to tell a person something (M9-T16). The in-app row is written first and is never undone by an
 * external failure. Email follows each person's choice: person, else role default, else event default.
 * Returns the in-app rows written.
 */
export async function notify(input: NotifyInput): Promise<Notification[]> {
  const event = getEventDef(input.event);
  const kind = input.kind ?? event.kind;
  return runInTenant(input.tenantId, async () => {
    const people = await resolveRecipients(input.recipients, input.actorId ?? null, input.ownerFallback ?? true);
    if (people.length === 0) return [];
    const resolved = await resolveChannelsFor(people, input.event);
    // One person's row, push and socket event do not depend on another's: write them together, rows kept in recipient order
    const written = await Promise.all(people.map(async (person) => {
      const channels = resolved.get(person.id)!.channels;
      if (!channels.inApp && !(event.ownerInAppRequired && isOwnerRole(person.role))) return null;
      const row = await writeRow(person, input, kind);
      emitNotification(getSocketInstance() as any, String(person.id), row);
      await pushInboxNew(row);
      return row;
    }));
    const rows = written.filter((r): r is Notification => r !== null);
    const external = people.filter((p) => {
      const c = resolved.get(p.id)!.channels;
      return c.email;
    });

    if (external.length > 0) {
      try {
        const available = await getTenantChannels();
        const wantsEmail = external.some((p) => resolved.get(p.id)!.channels.email);
        // Store name once for every recipient; a failed lookup only drops the Store row.
        let storeName: string | null = null;
        if (wantsEmail) {
          try {
            storeName = (await prisma.tenant.findUnique({ where: { id: input.tenantId }, select: { name: true } }))?.name ?? null;
          } catch { /* the Store row is left out */ }
        }
        const ctx: EmailContext = { storeName, timeZone: getStoreTimeZone(input.tenantId), at: new Date() };
        await Promise.all(external.map((p) => sendExternal(p, resolved.get(p.id)!.channels, input, available, ctx)));
      } catch (error) {
        logger.warn('Inbox: external channels failed', { event: input.event, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return rows;
  });
}
