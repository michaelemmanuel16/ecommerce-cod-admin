# M7 wave 1, lane B: fix round 1 (T06, T12)

Worktree `.claude/worktrees/m7-b`, branch `m7/lane-b`, test DB `ecommerce_cod_test_b`. Read `docs/plan/M7-agy-rules.md` first. One new commit: `fix: lane B review fixes (COD-64/COD-65, M7-T06/T12)`. Do not amend or rebase the earlier commits.

## 1. One path for customer counters
`customerStatsService` already recomputes a customer on every `ORDER_STATUS_CHANGED` event (`registerCustomerStatsListeners`). The new `customerStatsService.recompute(order.customerId, tx)` call in `orderStateMachine.applySideEffects` is a second path. Remove it (and the `customerId` you added to `SideEffectOrder`, and the `db` parameter on `recompute` if nothing else uses it). The refusal rule lives in the stats SQL only. If a test needs the counters right after a status change, wait for the listener in the test (the existing customer stats tests show how), do not add a sync path.

## 2. Override goes through the same rule
In `customerService.overrideCod`: write only the `codOverride`, `codOverrideAt`, `codOverrideNote`, `codOverrideBy` fields, then call `customerStatsService.recompute(customerId)` so `refusedOrders`, `riskLevel` and `codBlocked` come from the stats SQL. Do not hand-set `refusedOrders`, `riskLevel` or `codBlocked` in the service. Read the customer back after the recompute and return it. Result must be:
- allow=true: refused count 0, risk normal, not blocked.
- allow=false: refused count 0 (spec: the count restarts), blocked stays true.
Tests for both.

## 3. Assignment notice: keep the old one
T12 "new assigned order" already exists (F-314, `assignmentService`). Revert the `assignmentService` change and the `notifyOrderAssigned` signature and type changes (`'order'` type, "Order #X was assigned to you by <name>" text). The frontend shows notifications by type; a new type breaks it. If the integration test needs the event, assert the existing one.

## 4. Late call-back alert: run it, notify once, latest call only
- `checkAndNotifyLateCallbacks` has no caller. Add a repeating job every 5 minutes next to the jobs in `queues/agingQueue.ts` (same Bull pattern as `setupAgingCron`). It runs the check for each active tenant inside `runInTenant`. One failing tenant must not stop the others. Lane A adds a job in the same file for the queue wait alert; put yours in its own small function so both merge cleanly.
- Use only the latest call of each order. If the newest call is not `call_back_later`, there is no late call-back.
- Notify once per call: dedupe on `data.callId` (add it to the notification data), read or unread. Today a read notice comes back every run.
- Tests: newer call after the call-back gives no notice; second run gives no second notice even after the first is read.

## 5. Remove the `/api/inbox` alias
Reps already read their own rows at `/api/notifications`. Delete the `app.use('/api/inbox', ...)` line and point the tests at `/api/notifications`. Keep the two-rep test.

## 6. Upsell leaderboard rows: no made-up fields
In the `upsell` branch of `leaderboard()`: remove the `prisma.role.findFirst` lookup and the fake fields (`roleId`, `roleName`, `target`, `percent`, `delivered`, `closed`, `reason`). Rows hold `rank`, `userId`, `name`, `kind`, `payout`, `ranked`, `actual`, `extraValue`, `upsellCount`. Update the tests.

## Checks
`npx prisma generate`, `npx tsc --noEmit`, lint, all unit tests, and the integration files you touched against `ecommerce_cod_test_b`, with `--forceExit`. End with the DIGEST block.
