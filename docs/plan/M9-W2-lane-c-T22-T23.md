# M9 wave 2, lane C: COD-81 tasks T22, T23 (+ T21 follow-up wiring)

Worktree: `.claude/worktrees/m9-c`. Branch `m9/lane-c`. First run `git merge feature/m9-inbox-and-messages` (it has the M9 schema and your T21 merge), then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_c`. Do NOT change `prisma/schema.prisma`: lane A owns it. If you need a column, stop and say so in the report.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T21 to T23, decision O4) first. Then read `src/queues/workflowQueue.ts`, `src/queues/workflowEnqueue.ts`, `src/services/workflowService.ts`, `src/services/workflowActions.ts`, `src/controllers/publicOrderController.ts`, the M6 assignment code (`grep -rn "cursor" src/services | grep -i assign`), and the models `Workflow`, `WorkflowExecution`, `WorkflowTriggerOutbox` in `prisma/schema.prisma`.

## Part 1: T21 follow-up (do this first, own commit)
1. Move step state from `WorkflowExecution.output.steps` / `output.resumeAt` / `activeMs` to the real columns `steps`, `resumeAt` (keep `activeMs` inside `steps` metadata or `output`, your choice, say which). Set `failedStepIndex` on a failed step, `orderId` when the trigger has an order, `triggerSource` (screen | agent | mcp | import | payment | schedule | webhook | manual | catch_up). Old executions with `output.steps` must still read (fallback when `steps` is empty). Remove the `// M9-T21` comments you left.
2. Queue down: replace the in-process retry with `WorkflowTriggerOutbox`. When the add fails or takes over 5 s, write an outbox row and return. A repeat job (every 30 s) drains unprocessed rows oldest first, sets `processedAt`, increases `attempts` and stores `lastError`; after 10 attempts it marks the execution failed. Order creation still never fails or waits because Redis is down (keep your test). Rows processed over 7 days ago are deleted by the same job.
3. Public checkout: move the order write in `publicOrderController.ts` into a service function (orderService or a new `publicOrderService`), so `order.created` fires from the service. Behaviour, response shape and the existing public checkout tests stay the same. Keep your "fires once" test.
4. Delete `workflowService.processWorkflowExecution` (the old `setTimeout` path, unused in production) and its tests, plus anything only it used.

Commit: `feat(M9): workflow run state in columns, trigger outbox, public order via service (COD-81 T21)`.

## Part 2: T22 triggers
1. **Schedule.** `triggerType = 'schedule'`, `triggerData = { cron, timeZone }` (default the tenant's time zone, else `Africa/Accra`). Use the cron library already in `package.json` (do not add one; if none, use Bull repeat jobs with `cron` + `tz`). One repeat job per active schedule workflow, re-synced when a workflow is created, edited, switched on or off, or deleted. Each run sets `Workflow.lastScheduledRunAt`.
   - Late catch-up: on server start, for each schedule workflow, if a planned run was missed and it is less than 1 hour late, run it once with `triggerSource = 'catch_up'`. If it is 1 hour or more late, skip it, log one line, and write a `skipped` execution with reason `missed_schedule` so it shows in the run history.
   - `idempotencyKey = schedule:<workflowId>:<planned run ISO time>`. A second run for the same planned time does nothing (unique index).
   - A schedule run has no order. Conditions that need an order are refused at save for schedule workflows (400 with a clear message).
2. **Payment received.** `triggerType = 'payment_received'`. Fire it once from the payment settlement service when an order's payment becomes paid (any provider). `idempotencyKey = payment:<orderId>:<paymentId or reference>`. Test: a duplicate Paystack webhook fires it once.
3. **Webhook trigger.** `triggerType = 'webhook'`. On save, generate a random token (32 bytes, base64url), return it ONCE in the response, store only `sha256` hex in `Workflow.webhookTokenHash`. A "regenerate token" endpoint replaces it. `POST /api/workflows/hooks/:token` (no login) finds the workflow by hash, body `{ orderId?, data? }`.
   - `orderId` of another tenant's order, or an unknown order: 404. Unknown token: 404. Workflow off: 409.
   - Rate limit with the existing limiter (60 a minute per token).
   - Optional `Idempotency-Key` header becomes `webhook:<workflowId>:<header>`.
   - The token is never returned by list or get endpoints.

## Part 3: T23 "Assign to" action and Region condition
1. **Action `assign_to`.** Config `{ role: 'sales_rep' | 'delivery_agent' | 'partner', userIds: number[], split: 'even' | 'weighted' }`. Even = round robin across the list, stored cursor per workflow action (reuse the M6 cursor table or mechanism; do not invent a second one). Weighted = the M6 weighted cursor (each user's weight from the M6 settings). It assigns through the existing assignment service (no raw `prisma.order.update`), so the usual notifications, history and socket events fire. A deactivated user in the list is skipped; if all are skipped the order stays unassigned and the step result says why.
2. **Condition "Region is X".** Field `region`, operators `is` / `is_not` / `in`, compared against `Order.deliveryState` case-insensitive and trimmed. The value list for the UI comes from the store's country list: add `GET /api/workflows/meta/regions` that returns Ghana's 16 regions for a Ghana store (from the existing country data if the repo has it; else one constant file). Example from the plan must pass: condition Region is Ashanti + action Assign to Kofi assigns an Ashanti order to Kofi; a Volta order stays unassigned; two agents on one region split evenly.
3. **Old actions.** `assign_agent` and `add_tag`: leave them for T25 (it migrates them). Do not delete them now.
4. **Catch-up preview and run.** `GET /api/workflows/:id/catch-up/preview` returns the count (and first 20 ids) of current orders that match the workflow's trigger status and conditions and are not yet assigned. `POST /api/workflows/:id/catch-up` with `{ confirm: true }` runs the workflow on them with `triggerSource = 'catch_up'` through the queue (batched, 50 per job). Refused (409) when the workflow is off; 400 without `confirm`. Each order gets `idempotencyKey = catchup:<workflowId>:<orderId>:<workflow updatedAt>` so a double click does nothing.
5. Owner, admin and manager only for catch-up, token regenerate and schedule edits. Tenant scoped; another tenant's workflow is 404 (test).

## Tests
- Unit: cron sync on create/edit/off/delete; catch-up under and over 1 hour; schedule idempotency; token hash (raw token never stored, never in list/get); even split order; weighted split uses M6 weights; region compare case/space; save refuses order conditions on schedule workflows.
- Integration against `ecommerce_cod_test_c` (real Redis): schedule fires once and a double fire for the same time is ignored; payment trigger fires once on a duplicate settlement; webhook trigger 404 for other tenant's order and unknown token, 409 when off; the Ashanti/Kofi example; catch-up preview count, run needs confirm, double run does nothing; two tenants.
- Existing workflow, assignment, payment settlement and public checkout tests still pass: find them with `grep -rl` and run them by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Three commits: the Part 1 commit above, `feat(M9): schedule, payment and webhook triggers (COD-81 T22)`, `feat(M9): assign to action, region condition and catch-up (COD-81 T23)`. Do not push. Reply with: commit shas, files changed, check output, where the cron and cursor code came from, anything you changed from this spec and why.
