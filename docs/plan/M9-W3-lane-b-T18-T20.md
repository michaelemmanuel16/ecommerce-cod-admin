# M9 wave 3, lane B: COD-80 tasks T18, T19, T20 (reminders, threads and mentions, rep and agent inbox)

Worktree: `.claude/worktrees/m9-b`. Branch `m9/lane-b`. First run `git merge feature/m9-inbox-and-messages` (it has your T16/T17 merge), then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_b`. Do NOT change `prisma/schema.prisma`: lane A owns it. If you need a column, stop and say so in the report.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T18 to T20) first. Then read `src/services/inbox/` in full (your own T16/T17 code), the models `Reminder`, `Thread`, `Comment`, `ThreadRead`, and the existing queue pattern in `src/queues/` (pick the simplest existing repeat-job queue as the model).

All notifications go through `inboxService.notify`. Add any event you need to `inboxEvents.ts` (`reminder_due`, `mention`, `team_note` exist; check).

## T18: reminders
1. `POST /api/reminders` `{ subjectType?: order | customer | payout | product, subjectId?, note (max 1000), dueAt, assignedToId? }` (default assignee = me). `dueAt` in the past or more than 1 year ahead: 400. Subject must exist in my tenant (404 otherwise). `GET /api/reminders?status=pending|sent|cancelled&mine=1`, `PATCH /api/reminders/:id` (note, dueAt, cancel), `DELETE` = cancel. Only the creator, the assignee, owner and admin may change one.
2. Due job: a repeat job every minute picks `status = pending AND dueAt <= now` (index `[status, dueAt]`), claims each row with one `updateMany` (`pending` to `sent`, set `sentAt`) so two workers never send twice, then calls `notify({ event: 'reminder_due', kind: 'reminder', subject, recipients: [assignee] })`. External channels follow the assignee's preferences (already in `notify`); a channel that is not connected falls back to in-app only (already true in `notify`? check, and test).
3. Deactivated assignee: send to the creator with the note "<name> is deactivated; this reminder came to you". If the creator is also deactivated: the owner.
4. Restart safety: the job reads the DB, so a reminder due while the server was down fires on the next tick (test).

## T19: threads, comments, mentions
1. One thread per subject (`@@unique([tenantId, subjectType, subjectId])`), created on the first comment. Subjects: order, customer, payout, product.
2. `GET /api/threads/by-subject/:type/:id` returns the thread (or an empty one) with comments oldest first, author name, replies (`parentId`, one level), edited and deleted flags, and my unread count. Opening it upserts my `ThreadRead.lastReadAt`.
3. `POST /api/threads/by-subject/:type/:id/comments` `{ body, parentId?, mentionIds? }`. Body max 4000 characters (400 over that). Store the text as plain text; the API returns it as given and the frontend renders it as text, never as HTML (test that `<script>` comes back as the same text and that no endpoint returns it as HTML). Mentions: only active users of my tenant (an inactive or other-tenant id is 400). Each mentioned user gets ONE `mention` notification per comment (dedupe ids; editing a comment does not notify again; the author is never notified). Other people who commented in the thread get a `team_note` notification (not the author, not people already mentioned).
4. `PATCH /api/comments/:id` (author only, sets `editedAt`), `DELETE` (author, owner or admin; soft delete, body hidden as "Comment deleted").
5. A thread on a deleted subject is archived (`archivedAt`): hook into the delete paths for order, customer, product, payout (find them with grep; services only). An archived thread can be read but not commented on (409).
6. Who can see a thread: anyone in the tenant who can see the subject. A rep can open threads only for orders and customers they can see today (reuse the existing order and customer access checks).

## T20: rep and agent inbox
1. The inbox feed already scopes rows to the user. Add to the feed:
   - `view=assigned` for a rep: notifications whose subject is an order currently assigned to them.
   - Subject links for an order that moved to another rep stay in the old rep's list, with `subjectAccessible: false` (greyed in the UI), and the old rep cannot open the order from it (the order API already refuses; test it).
2. Events for M10 exist in `inboxEvents.ts` with defaults: `stock_incoming`, `payout_paid`, `delivery_rescheduled` (agents; in-app on). Add one helper per event in one file `src/services/inbox/agentEvents.ts` that calls `notify`. Wire `payout_paid` where a payout is marked paid today and `delivery_rescheduled` where a delivery date changes today (grep; services only). `stock_incoming` has no caller yet: say so.
3. Test: rep A never sees rep B's rows in any view; agent sees only their own.

## Tests
- Unit: reminder validation; claim-once; deactivated fallback; mention dedupe and author not notified; `team_note` recipients; comment length; inactive mention refused.
- Integration against `ecommerce_cod_test_b` (real Redis for the due job): reminder fires once at due time, also after a simulated restart; thread by subject; comments, replies, edit, delete; archived thread refuses a comment; rep cannot open a thread on another rep's order; two tenants 404; `view=assigned` and the moved-order case.
- Existing inbox, notification and assignment tests still pass: find with `grep -rl`, run by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Three commits: `feat(M9): reminders and due job (COD-80 T18)`, `feat(M9): threads, comments and mentions (COD-80 T19)`, `feat(M9): rep and agent inbox scope and agent events (COD-80 T20)`. Do not push. Reply with: commit shas, files changed, check output, the delete paths you hooked, anything you changed from this spec and why.
