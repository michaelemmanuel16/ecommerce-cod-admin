# M7 wave 2, lane A, fix round 1 (T10, T13)

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a`, test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. One commit: `fix: rep API part 1 review fixes (COD-65, M7-T10, M7-T13)`.

## Step 0: merge the feature branch first
Lane B (T11) is merged into `feature/m7-lead-conversion`. It also created `backend/src/services/repService.ts` and `backend/src/controllers/repController.ts`, and changed `backend/src/routes/repRoutes.ts`.
1. Run `git merge feature/m7-lead-conversion` in your worktree.
2. Resolve the conflicts so that ONE `repService.ts`, ONE `repController.ts` and ONE `repRoutes.ts` hold both lanes' endpoints. Keep all of lane B's code as it is.
3. Your T10 code must use lane B's patterns:
   - Controllers use `handler` and `actorOf` from `controllers/helpers`, like lane B's controllers.
   - Rep scope uses lane B's `resolveTargetRepId(actor, requestedRepId)` (with `isManagerUp`). Delete your `getTargetRepId` and its hard-coded role list.
   - `repId` is parsed with lane B's `parsePositiveInt` (400 on a bad value, for reps too).
4. Commit the merge as its own merge commit, then make the fix commit below.

## Fixes
1. **Feature flag default.** `frontend/src/config/features.ts`: put back `repApp: import.meta.env.VITE_FEATURE_REP_APP === 'true'`. The flag stays OFF by default (M3-T33). Do not change a default.
2. **No alias routes.** Remove `/me/summary`, `/me/today`, `/me/queue`. Keep one path each: `/summary`, `/today`, `/queue`, `/orders/:id/card`. Each route gets `requireResourcePermission(...)` like the lane B routes (`orders`/`view` for summary, queue and card; `analytics`/`view` for today).
3. **One field per value.** Summary returns `{ queue, inbox, todayConfirmed }` only (remove `pending`, `queueCount`, `unreadInbox`). Queue returns `{ tabs, orders, total, firstCallTargetMinutes, queueWaitAlertMinutes }` (remove `counts`; ADD the two minute values, the wave 3 Queue timer needs them).
4. **No swallowed errors.** Remove every `.catch(() => 0)`, `.catch(() => null)` and the empty `try/catch` around `getUpsellOptions`. A failure fails the request.
5. **Queue tab input.** Accept only `new`, `call_back`, `said_no`, `not_reachable` (or no tab). Anything else is 400. Remove the alias spellings (`callback`, `saidno`, ...).
6. **No invented defaults.** The 15 and 30 minute fallbacks: if `kpi/workingTime.ts` or the settings code already has default constants, use them. If not, add `DEFAULT_FIRST_CALL_TARGET_MINUTES = 15` and `DEFAULT_QUEUE_WAIT_ALERT_MINUTES = 30` once in `kpi/workingTime.ts` and use them everywhere these fallbacks appear (queueAlertService too, if it has its own).
7. **Formatting stays in the frontend.** Remove the `orderNumber` string field from queue, card and previous orders (the frontend formats ids with `formatOrderNumber`). Remove `waitTimerFormatted` and `callbackDueFormatted` (the frontend formats; the server returns the numbers). Keep `waitMinutes`, `waitTimerSeverity`, `callbackAt`, `callbackDue`, `callbackSeverity`.
8. **Money and names.** Every money value in the rep API goes out through `Money.toApi` (queue `totalAmount`; card `totalAmount`, `subtotal`, `deliveryFee`, item prices, previous order totals). Names use `fullName` from `utils/nameUtils`.
9. **Today.**
   - Month bounds: use `currentMonth` and `monthRange` from `kpi/dates` (remove the hand-built month strings).
   - Find the attainment row by `userId` only (remove the `roleName.includes('rep')` test).
   - Upsell line status: use the Prisma enum type, no `as any`.
10. **One-save guard (callService).** Make it one atomic check and one input field.
    - Input: only `expectedUpdatedAt` (validator: `optional().isISO8601()`). Remove `openedAt`, `orderUpdatedAt`, `lastUpdatedAt`, `expectedStatusVersion` from the controller, the interface and the validators. Remove the 500 ms margin.
    - Inside the transaction, replace the findUnique + checks + touch with one conditional update: `tx.order.updateMany({ where: { id, tenantId, status: 'pending_confirmation', ...(expectedUpdatedAt ? { updatedAt: new Date(expectedUpdatedAt) } : {}) }, data: { updatedAt: new Date() } })`. When `count === 0`, throw `AppError('Already handled', 409, 'ALREADY_HANDLED')`. Postgres re-checks the WHERE after the row lock, so two saves at the same time give one 200 and one 409.
    - Remove the copy of the "another rep's order" 403 check inside the transaction. It already exists before the transaction (M7-T03).
    - Before you change it: check that no existing flow logs a call on an order that is not `pending_confirmation`. If one exists, apply the status condition only when the order was pending when the save started, and report it under `decisions:`.
11. **One order number formatter, no aliases.**
    - Remove `export const orderNumber = formatOrderNumber` from both `backend/src/utils/orderNumber.ts` and `frontend/src/utils/orderNumber.ts`.
    - Delete `backend/src/utils/orderStatus.ts` (nothing uses it; the label source is `frontend/src/utils/orderStatus.ts`). Remove it from the grep test allow list.
    - Remove `getOrderStatusLabel` from the frontend file unless a caller uses it.
    - `whatsappService.ts` template params `#${o.orderId}`: use `formatOrderNumber(o.orderId)`.
    - `queueAlertService.ts`: `orderRef = order.orderNumber ? \`#${order.orderNumber}\` : formatOrderNumber(order.id)` stays as before unless `orderNumber` is the same id; if it is the same id, use `formatOrderNumber(order.id)` only.
12. **Grep test catches inline formatters.** In `orderFormatGrep.test.ts`, also fail on an inline order id template (`` `#${...id}` `` or `` `#${...orderId}` ``) outside `utils/orderNumber.ts`. Deposit ids in `agentReconciliationService.ts` are not order ids: add that one line to an explicit allow list with a comment. Add a test that the scanner flags a sample inline template.
13. **Dashboard registry.** Remove the `Proxy` in `frontend/src/config/dashboards/index.ts`. Put back the plain object. The flag-on redirect in `App.tsx` already sends reps to `/rep/today`.

## Tests
- Integration (`ecommerce_cod_test_a`): `repApiPart1.test.ts` updated, plus a test that two saves on one card at the same time give one 200 and one 409 (run both `POST /api/calls` with `Promise.all`); a stale `expectedUpdatedAt` gives 409; a bad tab gives 400; a bad repId gives 400 for a rep.
- Run also: `m7CallOutcomeService`, `m7UpsellService`, `m7CommissionEntries`, `m5CommissionPosting`, `kpiTimeToFirstCall`, `m7T11RepApiPart2`.
- Frontend vitest for your test files.

## Checks
generate, tsc, lint, unit, the integration files above with `--runInBand --forceExit`. Frontend tsc, lint, vitest. End with the DIGEST block.
