# M9 wave 4, lane B: COD-78 T08, T14 and COD-82 T26, T29 (message figures and log, message tracking, Connections API, CSV card)

Worktree: `.claude/worktrees/m9-b`. Branch `m9/lane-b`. First run `git merge feature/m9-inbox-and-messages` (it has all three lanes merged), then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_b`. Do NOT change `prisma/schema.prisma`: lane A owns it. If you need a column, stop and say so in the report.

Lane A is editing `src/services/messaging/` at the same time (templates, opt-outs). Put your read code in NEW files (`src/services/messaging/messageStats.ts`, `messageLogQuery.ts`) and do not edit lane A's files. If you need opt-out state, read `Customer` opt-out fields directly and add `// M9: use optOutService.isOptedOut after lane A merges`.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T08, T14, T26, T29; the retention table) first. Then read the models `MessageLog`, `MessageEvent`, `ConnectionEvent`, `Order` (`isTest`), the M8 Meta connection code (grep `MetaConnection`), the Paystack and WhatsApp connection code, `src/services/messaging/types.ts`, and the M5 partner CSV tool (grep `csv` in `src/routes`).

## T08: overview figures and message log API
1. ONE definition per figure in one file (`messageStats.ts`): sent = rows that reached `sent` or beyond; delivered = `delivered | read | replied`; read = `read | replied`; failed = `failed`; replied = `replied`; skipped = `skipped`. Rates divide by sent; a zero denominator returns `null` (the UI shows a dash).
2. `GET /api/messages/overview?from&to&channel` returns the tiles, per channel, from that file. `GET /api/messages/log` with filters channel, status, date range, recipient (phone or name), cursor paging newest first; each row has the stored phone or email, status, time, order and customer links. A message to a deleted customer shows the stored phone and no customer link.
3. Contract test: on one fixture, the tile counts equal the counts of the log rows under the same filters, for every status and channel. No campaign totals (bulk send is parked).
4. Access: owner, admin, manager see all; a rep sees messages for orders assigned to them and conversations they can see (reuse `visibilityWhere` from `conversationService` read-only, import it, do not edit it). Tenant scoped.

## T14: order and customer message tracking
1. `GET /api/orders/:id/messages` and `GET /api/customers/:id/messages`: each message with channel, status, time, body preview, and `inReplyToId`; inbound replies included. Access = the existing order and customer access checks (reuse `assertSubjectVisible` from `services/inbox/subjectAccess.ts`).
2. An opted-out customer response carries `optOut: { whatsapp, sms, email }` so the UI can show the note.

## T26: Connections API
1. `GET /api/connections`: one entry per card: `sms` (Arkesel), `whatsapp`, `email` (Resend platform sender or tenant SMTP), `paystack`, `meta` (M8), `checkout` (summary), `csv`. Each entry: `status` (`connected | not_connected | error`), `reason` (short text when error or not connected), `lastEventAt`. No partner sync status for any delivery partner (O7: no partner key card).
2. Activity log service: `recordConnectionEvent({ tenantId, connection, level: info | warning | error, message, data? })` writing `ConnectionEvent`. Call it from the places that already log connection problems (Meta token health, WhatsApp token alerts, Paystack webhook signature failure, SMS provider errors: grep for the `system_problem` notify calls and add one line next to each; services only). `GET /api/connections/activity?level=all|error|warning&cursor` with counts per tab. Rows older than 90 days are deleted by an existing daily cleanup job (add it to the cleanup queue lane A does not own, or a small new repeat job; say which).
3. Checkout website summary: the store's checkout forms count and last order from checkout. A tenant with no checkout form returns `checkout: { status: 'not_connected', reason: 'Create a checkout form' }`.
4. `Order.isTest`: the column exists. Orders created by a connection "test" action (the T28 webhook test endpoint, checkout test mode if it exists) set `isTest = true`; KPI and list queries that already exclude test data are out of scope, but `GET /api/connections` and the message figures exclude `isTest` orders. Say what else reads it.
5. Owner and admin only for activity; anyone with `settings:view` for the card list (check the permission names used by the settings routes).

## T29: CSV upload card
1. `GET /api/connections/csv/template` downloads a CSV with the M5 partner CSV columns (read them from the M5 code, do not copy by hand).
2. The `csv` card entry carries the link to the existing CSV preview route.

## Tests
- Unit: figure definitions (each status counted in the right tiles); zero denominator null; card status rules; activity levels.
- Integration against `ecommerce_cod_test_b`: overview equals log on a fixture (contract test); log filters; deleted customer row; rep sees only own; order and customer messages with access 403/404; connections list for a bare tenant and a fully connected tenant; activity counts and 90-day delete; CSV template columns equal the M5 columns; two tenants.
- Existing message status, conversation, Meta connection and webhook tests still pass: find with `grep -rl` and run by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Three commits: `feat(M9): message figures and log API (COD-78 T08)`, `feat(M9): order and customer message tracking (COD-78 T14)`, `feat(M9): connections API, activity log and CSV card (COD-82 T26, T29)`. Do not push. Reply with: commit shas, files changed, check output, the places you added `recordConnectionEvent`, anything you changed from this spec and why.
