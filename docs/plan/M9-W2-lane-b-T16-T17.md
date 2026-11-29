# M9 wave 2, lane B: COD-80 tasks T16, T17 (inbox service, inbox feed API)

Worktree: `.claude/worktrees/m9-b`. Branch `m9/lane-b`. First run `git merge feature/m9-inbox-and-messages` so you have the M9 schema, then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_b`. Do NOT change `prisma/schema.prisma`: lane A owns it. If you need a column, stop and say so in the report.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T16, T17, T20) first. Then read `src/services/notificationService.ts`, `src/services/queueAlertService.ts`, `src/controllers/notificationController.ts`, `src/routes/notificationRoutes.ts`, `src/sockets/index.ts`, `src/sockets/rooms.ts`, and the models `Notification`, `NotificationPreference`, `RoleNotificationDefault` in `prisma/schema.prisma`.

## T16: one inbox service
1. `src/services/inbox/inboxService.ts` with `notify({ tenantId, event, kind, subject?: { type, id }, recipients: userId[] | 'owner', actorId?, title, message, data? })`.
   - An event list in one file (`inboxEvents.ts`): name, default kind, default channels per role, and whether the owner may turn in-app off. Include at least: `customer_reply`, `mention`, `reminder_due`, `team_note`, `order_assigned`, `late_callback`, `overdue_collections`, `queue_wait`, `no_assignee_available`, `agent_blocked`, `agent_unblocked`, `stock_incoming`, `payout_paid`, `delivery_rescheduled`, `system_problem` (meta token, meta pull, whatsapp token, job failures), `workflow_failed`, `connection_error`.
   - An empty recipient list, or recipients who are all deactivated, goes to the tenant owner (owner = the tenant's `super_admin`/`admin` rule the code already uses in `findTenantAdmins`; reuse it).
   - It always writes the in-app row first. Then external channels (email, SMS, WhatsApp) by preference: person preference, else role default, else event default. It sends through the existing senders (`emailService`, `smsService`, `whatsappService`) — lane A is moving those behind one interface at the same time, so call only their existing public functions. An external failure is logged and never removes or fails the in-app row.
   - The actor is never notified about their own action.
2. Move every existing caller to `notify` (`createNotification`, `notifyOrderAssigned`, `notifyLateCallback`, `notifyAdminsOverdueCollections`, `notifyAgentBlocked`, `notifyAgentUnblocked`, `notifyAdminsNoAssigneeAvailable`, queue alerts, and any `prisma.notification.create` outside the service — find them with grep). Delete the old helpers that then have no caller. Keep socket emits working.
3. Preference API: `GET/PUT /api/notifications/preferences` (my preferences, merged with role defaults, each channel with `available: false` and a hint when that channel is not connected for the tenant), `GET/PUT /api/notifications/role-defaults` (owner and admin only). Turning in-app off for an event marked owner-required (`system_problem`) is refused for the owner with 400.

## T17: inbox feed API
1. `GET /api/inbox` with `view` = `all | alerts | replies | mentions | reminders | notes | assigned` (assigned = items whose subject is assigned to me), `status` = `open | done | snoozed`, cursor paging (newest first). Each row includes the subject link; if the subject no longer exists the row says `subjectDeleted: true` and the UI greys the link (resolve in one query per subject type, not per row).
2. `PATCH /api/inbox/:id` with `read`, `done`, `snoozedUntil` (future only); `POST /api/inbox/mark-all` (by view). Snoozed rows leave the open list until the time passes, but an Alert that is snoozed still counts in the Alerts count.
3. `GET /api/inbox/counts`: unread per view, from the database. It must work when the socket is down.
4. Socket: emit `inbox:new` and `inbox:counts` to the user's room. Rooms are tenant scoped (check `rooms.ts`; a user in tenant A must never join a tenant B room — add a test).
5. Scope: each person sees only their own rows. The owner sees their own rows plus a `scope=all` option that lists all rows in the tenant. A rep never sees another rep's rows (test).
6. Keep the four old `/api/notifications` routes working (the current bell uses them) by mapping them to the new service.

## Tests
- Unit: event list defaults, owner fallback, actor not notified, external failure keeps the in-app row, preference merge order, owner cannot turn off `system_problem` in-app.
- Integration against `ecommerce_cod_test_b`: feed views and paging, done, snooze, mark all, counts, deleted subject, rep cannot see another rep's rows, two tenants.
- Existing notification, queue alert, late callback and overdue tests still pass: find them with `grep -rl` and run them by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Two commits: `feat(M9): inbox service, event list and preferences (COD-80 T16)` and `feat(M9): inbox feed API, counts and realtime (COD-80 T17)`. Do not push. Reply with: commit shas, files changed, the callers you moved, check output, anything you changed from this spec and why.
