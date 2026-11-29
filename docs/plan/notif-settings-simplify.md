# Spec: simplify Notification settings

Owner approved 2026-11-16. One PR to `develop`. Repo: /Users/mac/Downloads/claude/ecommerce-cod-admin.

## Problem
The Notification settings page (`/inbox?view=settings`) shows every person all 20 events × 4 channels.
Many rows can never reach that person's role. Two events are never sent. SMS and WhatsApp staff alerts do not work.

## Changes

### 1. Each event lists the roles it can reach
- In `backend/src/services/inbox/inboxEvents.ts`, add `roles: UserRole[]` and `group: string` to `InboxEventDef`.
- The preferences API (`inboxPreferences.ts` and its routes) returns only the events whose `roles` include:
  - "My notifications": the signed-in person's role.
  - "Role defaults": the selected role.
- Saving a preference for an event outside that role's list is rejected with 400.
- Proposed role map. **Verify each line against the code that picks the recipients** (the `notify(...)` call sites). If the code sends to a role that is not listed, add that role, and list every change in your report.

| Group | Event | Roles |
|---|---|---|
| Conversations | customer_reply, conversation_assigned | sales_rep, manager, admin, super_admin |
| Conversations | mention, team_note | all roles |
| Orders and calls | order_assigned, late_callback | sales_rep, manager, admin, super_admin |
| Orders and calls | reminder_due | all roles |
| Orders and calls | queue_wait, no_assignee_available | manager, admin, super_admin |
| Delivery and money | stock_incoming, payout_paid, delivery_rescheduled | delivery_agent |
| Delivery and money | overdue_collections | manager, admin, super_admin (add accountant if the code sends to it) |
| Team | agent_blocked, finding_assigned, target_returned | verify from code; owner/admin/manager at least for agent_blocked |
| System | system_problem | admin, super_admin |

### 2. Delete the two events that are never sent
- Remove `workflow_failed` and `connection_error` from the list.
- First confirm with `git grep` that no production code sends them (only tests do today). Update those tests.

### 3. One row for blocked and unblocked
- Keep the event name `agent_blocked` (stored preferences already use it, so no data migration).
- New label: "An agent account was blocked or unblocked".
- `notificationService.ts:159` sends the unblock with event `agent_blocked`. The title and message still say "unblocked".
- Remove `agent_unblocked` from the list.
- Do not change `agentReconciliationController.ts:303/331` unless it calls `notify` with these names; report what it does.

### 4. Only In-app and Email
- Staff notifications use only `inApp` and `email`. Remove `sms` and `whatsapp` from the notification `CHANNELS` and from the send code in `inboxService.ts` (about lines 68-72).
- Keep the database columns. No schema migration.
- The page shows two columns. Remove the "channel not connected" hints for SMS and WhatsApp.
- Do not touch staff invite channels (`staffSchema.ts` INVITE_CHANNELS, `PersonModal.tsx`) or customer unsubscribe (`unsubscribeRoutes.ts`). They are a different feature.

### 5. Group the rows
- The table shows a small heading row for each group, in the order of the table above. Skip a group with no rows for that role.

### 6. Old notifications still show
- Notification rows already stored with type `agent_unblocked`, `workflow_failed` or `connection_error` must still render in the Inbox list with no crash. Check every place that looks up an event by `Notification.type` (for example `getEventDef`, which throws on unknown names). Add a test.

## Out of scope
No new events. No WhatsApp template work. No visual redesign beyond the group headings.

## Done when
1. A sales_rep sees about 7 rows, a delivery_agent about 5, the owner about 13. Report the real numbers.
2. Only In-app and Email columns show.
3. Backend unit and integration tests for inbox events and preferences pass. Frontend typecheck and tests for NotificationSettings pass. Run `npx prisma generate` before `tsc`.
4. Browser check on the local app (backend on port 3005, frontend Vite on another port; never stop port 3000): sign in as an owner and a rep (create local QA users if needed) and screenshot the settings page for each.
5. Draft PR to `develop` with the role map you ended with in the description.
