# M9 wave 6, lane B: COD-84 T36 (order drawer and customer page: messages, reminder, team notes) and T39 (notification settings)

Read `M9-W5-common.md` first. Your branch has your wave 5 Inbox work. Backend: message tracking (`/api/orders/:id/messages`, `/api/customers/:id/messages`, grep `messageTracking`), `/api/reminders`, team notes routes, notification preferences (grep `preferences` and `notificationSettings` in backend routes and services). Mockups: `inbox.html`, `settings.html`.

## Commit 1: T36 order drawer and customer page
1. Order drawer and customer page: a Messages block (each message with channel, status sent/delivered/read/failed/replied, time; link to the conversation).
2. "Set reminder" popover on the order drawer (date and time; past dates blocked in the picker and refused by the API).
3. Team notes thread on the order and the customer: write a note, reply, @mention (only active users listed). Use the same note components as the Inbox thread from wave 5; do not build a second set.
4. Commit: `feat(M9): messages, reminders and team notes on orders and customers (COD-84 T36)`.

## Commit 2: T39 notification settings
1. Notification settings: a "My notifications" view (the person's own choices per event and channel) and a role-defaults view for owner/admin. Both save through the API. This view is also used by the agent app in M10: build it as a component that takes the user, not a page-only block.
2. Settings Notifications tab: a pointer to the new view. Remove the two dead toggles (find them in the current Settings notification UI; name them in the report).
3. A channel switch is disabled with a hint ("Connect WhatsApp in Connections") when that channel is not connected (read from `/api/connections`).
4. Check the "Export my data" scope and any notification-preferences migration the plan lists (M9.md: "Query `preferences` first"): query the local DB, report counts; migrate only if rows exist and the shape changed.
5. Commit: `feat(M9): notification settings (COD-84 T39)`.

## Tests (besides the common list)
Messages block shows statuses; past reminder refused; note with mention calls the API with the user id; disabled switch shows the hint when the channel is not connected; preferences save.

## Commit 3: wave 5 follow-ups (Opus review of T37, T38, T40)
1. You saw once that the first click on the thread icon of an unread mention marked it read but did not open the drawer. Try to reproduce it (click the thread icon on 3 unread mentions, fresh load each time). If you find the cause (for example, the row re-renders on the read update and drops the click), fix it and add a test. If it does not reproduce, say so.
2. Use `npx tsc -p tsconfig.app.json --noEmit` for the frontend type check (the root `npx tsc --noEmit` checks nothing). No new errors in files you touch.
3. Never `pkill` by a pattern that matches other lanes' servers; stop only the process ids you started.
4. Commit (only if there is a fix): `fix(M9): thread opens on first click (COD-84)`.
