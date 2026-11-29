# M9 wave 1, lane B: COD-82 task T28 (inbound order webhooks, backend)

Worktree: `.claude/worktrees/m9-b`. Branch `m9/lane-b` (from `feature/m9-inbox-and-messages`). Test DB `ecommerce_cod_test_b` (docker container `ecommerce-postgres-dev`, user `ecommerce_user`, password in `backend/.env.test`). Do NOT change `prisma/schema.prisma` or add migrations: lane A owns the schema this wave.

Read the repo `CLAUDE.md` and `docs/plan/M9.md` (section "Approved scope", row T28) first.

## Context
- `src/services/webhookService.ts` and `src/routes/webhookRoutes.ts` already create, update, delete, process (by id and by `uniqueUrl`), log, test and retry webhooks. T28 hardens this. Read it all before you change it.
- LIVE USER: the Magic Groove quiz page sends real orders to webhook config id 5 today (quiz orders have `webhook_data.order_id` starting with `mgq-`). Its existing secret, headers and mapping must keep working without any change by the owner. New validation applies only when someone creates or edits a webhook, never when a request is received.

## Done criteria (from the plan, made exact)
1. **Secret length.** Create and update refuse a secret shorter than 16 characters with a 400 and a clear message. An existing short secret keeps working on receive.
2. **Custom headers.** A webhook can store custom headers (name to value) that the sender must send. Receive checks them with a constant-time compare and returns 401 when one is missing or wrong. Header names are case-insensitive. Values are never returned in full by the API (mask them like the secret).
3. **Tenant on logs.** Every `WebhookLog` row has the webhook's `tenantId`, including the failure paths (bad signature, bad JSON, unknown url). An unknown url writes no row and returns 404.
4. **Field mapping.** Mapped fields create the order through the existing order service path (no raw `prisma.order.create` in webhook code). A field value that does not map (for example an unknown product variant text) goes into the order `notes`, not lost. The only required field is the phone (plan default). Missing phone: the log says why and no order is made.
5. **Invalid JSON.** A body that is not valid JSON returns 400 with the parse error and its line or position, and writes a failed log row.
6. **Sample JSON test.** `POST .../:id/test` maps the sample and returns the mapped result, and creates no order, no customer and no log marked success (check the DB in the test).
7. **Retry.** A failed log can be retried by `POST .../logs/:logId/retry` (keep the current route if it exists). A retry writes a NEW log row; the old row stays. A retry of a success row is refused (409). Lane A adds `WebhookLog.retryOfId` and `WebhookLog.orderId` this wave; do not use them yet, and leave one `// M9-T28: link retryOfId/orderId after schema merge` comment where they go.
8. **Two tenants.** Tenant A cannot read, edit, test or retry tenant B's webhooks or logs (404). Add this test.

## Tests
- Integration tests under `src/__tests__/integration/` for 1 to 8, against `ecommerce_cod_test_b`. Include a case that replays a quiz-shaped body (`mgq-` order id) against a config shaped like id 5 and creates the order as today.
- Run only the files you add or change: `npx jest --runInBand --forceExit <files>` with `timeout 900`, plus `npx jest --runInBand --forceExit src/__tests__/unit`. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
One commit: `feat(M9): harden inbound order webhooks (COD-82 T28)`. Do not push. Reply with: commit sha, files changed, check output, how id 5 stays compatible, anything you changed from this spec and why.
