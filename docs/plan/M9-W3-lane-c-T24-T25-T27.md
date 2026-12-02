# M9 wave 3, lane C: condition fix, then COD-81 T24, T25 and COD-82 T27

Worktree: `.claude/worktrees/m9-c`. Branch `m9/lane-c`. First run `git merge feature/m9-inbox-and-messages` (it has all three lanes merged), then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_c`. Do NOT change `prisma/schema.prisma`: lane A owns it. A data-only SQL migration (no schema change) is allowed for T25; say so in the report. If you need a column, stop and say so.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T24, T25, T27) first. Then your own workflow code (`src/queues/workflow*.ts`, `src/services/workflow*.ts`, `src/utils/conditionEvaluator.ts`), the models `WorkflowExecution` (`mode`, `steps`, `failedStepIndex`), `Workflow`, `PaymentConnection`, and the existing Paystack settings, WhatsApp OAuth, SMS and SMTP settings code (grep `paystack`, `oauth`, `smtp` in `src/controllers` and `src/services`). For T27 read the M3b-T03 payment provider interface (grep `PaymentProvider`).

## Part 1: run-level conditions (own commit, first)
Your report said `order_created` workflows skip workflow-level conditions, so Region plus a send action runs for every order. Fix it: every trigger type evaluates the workflow's conditions once before the first step. A run whose conditions do not match writes a `skipped` execution with reason `conditions_not_met` (so it shows in history) and runs no step. `assign_to` keeps its own check (no double effect). Test: Region is Ashanti + send_sms sends for an Ashanti order and not for a Volta order. List the live workflows on the local DB that would change behaviour (count by trigger type) in the report; do not touch prod.

Commit: `fix(M9): evaluate workflow conditions for every trigger (COD-81)`.

## Part 2: T24 run history, retry, manual run, test run
1. `GET /api/workflows/:id/executions` (exists): each row has status, triggerSource, orderId, started/finished, and the step list with each step's result and error. `GET /api/workflows/executions/:executionId` for one run.
2. `POST /api/workflows/executions/:executionId/retry`: only a `failed` run; runs again from `failedStepIndex` through the queue (new execution row linked to the old one in `output.retryOf` or an existing column; say which), idempotency key `retry:<executionId>`. A second retry while one is pending: 409.
3. Manual run: `POST /api/workflows/:id/run` `{ orderIds: number[] (1..500), confirm?: boolean }`. If any order already has a live or completed run of this workflow, the first call returns 200 `{ warning: 'already_ran', orderIds: [...] }` and runs nothing; with `confirm: true` it runs all. `triggerSource = manual`. Batched 50 per job like catch-up.
4. Test run: `POST /api/workflows/:id/test` `{ orderId? }` on a draft or active workflow: evaluates conditions and returns the plan (each step and what it would do), writes an execution with `mode = test`, and sends nothing (no SMS, WhatsApp, email, HTTP, assignment, status change). Prove with a test that the senders and assignment service are never called.
5. Access: `workflows:execute` for run, retry and test; tenant scoped; other tenant 404.

Commit: `feat(M9): run history, retry, manual and test runs (COD-81 T24)`.

## Part 3: T25 list, gallery, validation
1. `GET /api/workflows` adds per workflow: runs in the last 30 days, success and failed counts, last run time; and a summary block (active count, runs today, failures today).
2. Template gallery (`GET /api/workflows/templates`, exists): no "Shopify order import" card. Each template lists the connections it needs; a template that needs WhatsApp returns `needs: ['whatsapp']` and `available: false` with "Needs WhatsApp in Connections" when the tenant has no WhatsApp connection.
3. Validation on save: empty condition value, numeric operator (`gt`, `lt`, `gte`, `lte`) on a text field, unknown field, and more than 10 actions are refused with 400 and a clear message per error.
4. Remove the `assign_agent` and `add_tag` actions. A data-only migration rewrites old workflows: `assign_agent` becomes `assign_to` with role `delivery_agent` and the same user list, split even; `add_tag` becomes `update_order` with the tag (if `update_order` supports tags; else say what you did). Count of workflows unchanged; test on the fixture. Note: the enum values stay in the schema (lane A owns it); the code refuses them on save.

Commit: `feat(M9): workflow list stats, gallery and validation (COD-81 T25)`.

## Part 4: T27 settings backends
1. Paystack settings through the M3b-T03 payment provider interface: save keys via the existing `PaymentConnection` path. A key whose prefix does not match the mode (`sk_test_` for test, `sk_live_` for live; same for `pk_`) is refused with 400. A webhook with a bad signature returns 401 and calls `recordConnectionEvent` if it exists by then, else logs (lane B builds it now; add `// M9: recordConnectionEvent after lane B merges`).
2. WhatsApp OAuth state in Redis (key with tenant and user, 10 min TTL) instead of memory, so it survives a restart. A missing or expired state shows "Start again" (the callback redirects to the Connections page with `?error=start_again`).
3. SMS report URL: `GET /api/settings/sms/report-url` returns the callback URL with the token (owner and admin only) so the owner can paste it into the Arkesel dashboard.
4. SMTP fields and `POST /api/settings/smtp/test`: sends one test email to the caller; on failure returns the server's error text (400).
5. Delete the legacy settings handler for these (grep for the old Paystack and WhatsApp settings endpoints the UI no longer needs; list what you deleted) and the "Nigeria only" text.

Commit: `feat(M9): Paystack, WhatsApp OAuth, SMS report URL and SMTP settings (COD-82 T27)`.

## Tests
- Unit: conditions gate for each trigger; retry from failed step; test run calls no sender; already-ran warning; validation errors; action migration mapping; key prefix rule; OAuth state TTL.
- Integration against `ecommerce_cod_test_c` (real Redis): Ashanti/Volta send; history with step results; retry once, second retry 409; manual run warning then confirm; test run sends nothing and writes `mode=test`; list stats; gallery needs WhatsApp; validation 400s; migration count; Paystack wrong prefix 400; bad signature 401; OAuth state survives a new Redis client; SMTP test error text; two tenants 404.
- Existing workflow, assignment, payment, Paystack webhook, WhatsApp settings and settings tests still pass: find with `grep -rl` and run by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Four commits as named above. Do not push. Reply with: commit shas, files changed, check output, the live-workflow count from Part 1, the legacy handlers you deleted, anything you changed from this spec and why.
