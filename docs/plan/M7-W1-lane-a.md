# M7 wave 1, lane A: COD-64 tasks T05, T08, T09

Lane A. Worktree: `.claude/worktrees/m7-a`. Branch `m7/lane-a`. Test DB `ecommerce_cod_test_a`. You are the only lane that may change the schema; if you add a migration, apply its SQL by hand to `ecommerce_cod_test_a` (docker container `ecommerce-postgres-dev`, user `ecommerce_user`: `docker exec -i ecommerce-postgres-dev psql -U ecommerce_user -d ecommerce_cod_test_a < migration.sql`) and `npx prisma migrate diff` must show no drift.

Read `docs/plan/M7-agy-rules.md` first. Tasks, in order, one commit each:

### T05: operating hours and time-to-first-call clock
- Settings fields `operatingHours`, `autoConfirmEnabled`, `autoConfirmChannel` already exist (schema line ~814). Add the Operations settings API (get/update) next to the existing settings routes. Hours per weekday, in the store time zone (`getStoreTimeZone` in `services/kpi/dates.ts`). Overnight ranges (close before open) are a 400.
- `GET /api/rep/stats/time-to-first-call`: counts only open hours. Order at 21:00, opening 08:00, first call 08:10 = 10 min. First call before order clamps to 0. An order confirmed by customer YES counts as "auto-confirmed", not a call.
- Queue wait alert at 30 min (a service function plus an in-app notification via `notificationService`; settings key for the minutes, default 30).
- Unit tests for overnight gap, weekend closed day, first morning order, clamp.

### T08: auto-confirm send
- At COD order create (all create paths: checkout, admin, rep, import if it already triggers side effects; check `orderSideEffects.ts`), if `autoConfirmEnabled`, create a `ConfirmToken` and send one message on `autoConfirmChannel` (WhatsApp via `whatsappService`, SMS via `smsService`, existing WhatsApp->SMS fallback). No operating-hours hold (P4). Set `Order.autoConfirmSentAt`. Exactly one send per order.
- Public API `GET /api/public/confirm/:token` (order summary, no private data beyond what the customer gave) and `POST /api/public/confirm/:token` {action: yes|change, ...}. YES calls a new `orderService.confirmByCustomer` (order `confirmed`, `customerResponse=yes`, no commission entry, no call row). A second YES is ignored (200, no change). A reply after the order is cancelled is ignored and logged. Expired or used token = 410. Rate-limit like `publicOrderRoutes.ts`.
- Disabled setting sends nothing. Tests stub the senders.

### T09: inbound WhatsApp core
- Extend the existing WhatsApp webhook (`resolveWhatsappTenantFromPayload`, signature check): store inbound messages (use `MessageLog` with a direction, or a small new model if `MessageLog` cannot hold inbound; tenant scoped), link to the customer by phone and to the message it answers.
- Keywords (trim, case-insensitive, also common forms "Yes", "YES.", "No"): YES on an order with an open auto-confirm calls `confirmByCustomer`. NO sets `saidNo=true`, `requiresManualCall=true`, `customerResponse=no`, order stays open and stays in the queue (P2). Unknown number: store, do not drop. Bad signature: 401, nothing stored. No Conversations screen (that is M9).
- Integration tests: signature, tenant routing by phone number id, YES (no commission entry), NO, unknown number, duplicate webhook delivery is idempotent.
