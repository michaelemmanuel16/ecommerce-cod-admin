# M9 wave 5, lane B: COD-84 T37 (Inbox UI), T38 (bell, sidebar pill, realtime counts), T40 (rep inbox)

Read `M9-W5-common.md` first. Mockup `docs/mockups/v2/inbox.html`. Backend: `/api/inbox`, `/api/reminders`, `/api/notifications`, team notes routes (grep `notes` in `backend/src/routes`), `services/inbox/inboxEvents.ts` (socket events). Frontend: `components/shell/NotificationMenu.tsx`, `notificationText.ts`, `Sidebar.tsx`, `navModel.ts` (`inbox` has `to: null`, `count: 'inbox'`), the socket client the app already uses (grep `socket.io-client`), rep app `pages/rep/`.

## Commit 1: T37 Inbox page `/inbox`
1. Nav `inbox` points to `/inbox`. Feed sections from the API: All, Assigned to me, Mentions, Replies, Reminders, Team notes (use the API's own filters; show only what it supports).
2. Row: type, title, who, order or customer link, time, unread mark. Row actions: Open (goes to the order, customer or conversation), Mark done, Snooze (choices the API supports), Set reminder (date and time; past dates are blocked in the picker and refused by the API).
3. Thread: a team note opens its thread with replies and @mention (the mention picker lists only active users; deactivated users never show). 
4. Empty state per section. A rep sees only their own items (API scoped); owner sees all.
5. Commit: `feat(M9): Inbox page (COD-84 T37)`.

## Commit 2: T38 bell, sidebar pill, rail counts
1. The bell shows unread count and list from the database API, not from memory. Mark read, mark all read.
2. The sidebar Inbox pill and any rail counts update from socket events without reload. When the socket drops, poll every 60 seconds; stop polling when it reconnects.
3. Remove any old in-memory notification count path that this replaces (list what you removed).
4. Commit: `feat(M9): notification bell and live inbox counts (COD-84 T38)`.

## Commit 3: T40 rep inbox screen
1. In the rep app (`RepShell`), an Inbox screen: reminders, notifications and notes for this rep (same APIs, rep scope). Replace `RepComingSoon` for inbox if it is used there.
2. A mention notifies once (check the API; if the UI could show duplicates from socket plus poll, de-duplicate by id).
3. Commit: `feat(M9): rep inbox screen (COD-84 T40)`.

## Tests (besides the common list)
Past date refused in the reminder picker; mention picker hides deactivated users; socket event raises the pill; socket drop starts a 60 s poll (fake timers) and reconnect stops it; duplicate event shows once.
