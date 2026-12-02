# M7 wave 2, lane B, fix round 1: COD-65 T11

Lane B. Worktree `.claude/worktrees/m7-b`, branch `m7/lane-b`, test DB `ecommerce_cod_test_b`. Read `docs/plan/M7-agy-rules.md` first. No schema change. One commit on top of 752bc138.

Review of 752bc138 found these problems. Fix every item. Reuse the existing services named below; do not write a second version of a rule that already exists.

1. **One path per endpoint.** Remove the aliases `/me/orders`, `/me/numbers`, `/me/earnings`, `/me/reward`, `/reward`, `/pay-ledger`. Keep: `/orders`, `/numbers`, `/earnings`, `/reward-progress`, `/payouts`. Remove alias tests.
2. **Earnings uses the one owed rule.** `payoutService.ts` has `summarize()` ("The one owed rule ... The form, the tab and the payout check all read this"). Your code computes owed as earned minus the sum of `Payout.amount`, a second rule that can disagree with Finance. Build the totals with `summarize()` over the rep's entries (same `where` as `payoutService.getOwed`). `owed` is `summary.owed`. Keep `overpaid`/`isOverpaid` fields: set them only when `summary.owed` is below 0 (today the rule cannot go below 0; do not invent a clawback rule). Per-order lines: base, upsell (non-void), `reversal` = the sum of `void` entries of that order when the order is returned or failed, else null. Remove the `net` and `for` fields (invented). Payment history: `date, amount, status, notes` from the rep's `Payout` rows.
3. **No hard-coded GH₵8.** `openOrdersNote` must use the store currency and the base commission from `rewardService` rep pay settings (`repPay.baseCommission`, default 8.00), formatted with the existing money formatter.
4. **My numbers: reuse `teamReport`.** `services/teamReportService.ts` `teamReport(tenantId, from, to)` already returns per rep: confirmation %, delivered-from-confirmed %, time to first call, `upsellRate`, `extraValue`, `targetHit`. Take the rep's row from it. Delete your own upsell rate, extra value and target-progress math. Keep calls today/week/month, outcome counts, calls per day and the order breakdown, with these fixes:
   - Calls per day: one query for the 14 days (read `createdAt` of the rep's calls and bucket by store-local date), not 14 queries in a loop.
   - Week start in the store time zone (use the `kpi/dates` helpers), not UTC.
   - Input: `period` (YYYY-MM) only; validate it (400 on a bad value). Remove `from`/`to` on numbers so every part of the response uses the same month.
   - Do not swallow leaderboard errors with try/catch; let them fail the request.
5. **My orders:**
   - No status label map in the backend. Return `status` only; the frontend has the one label source (`frontend/src/utils/orderStatus.ts`). Delete `statusToLabel` and `statusLabel` (your map also labels `cancelled` as "Declined", which is wrong).
   - Status filter: accept real `OrderStatus` values (comma list). An unknown value returns 400, not a Prisma 500. Remove the invented group names (`waiting_to_dispatch`, `failed`, `declined`).
   - Search: one param `q`, matching order id (with or without `#`), customer first/last name, phone, alternate phone. Remove `search` and the area matches. Remove unused `sortBy`, `from`, `to`.
   - Remove `orderNumber` (`#id`); the frontend formats the id.
6. **Reward progress:** pick the tiers by the rep's `roleId` from the attainment only; remove the hard-coded `roleName === 'Call rep'`. Remove the constant `payout: true` field.
7. **Validation:** `repId`, `page`, `limit` that are not positive whole numbers return 400 (now `Number('x')` gives NaN).
8. Tests: update `m7T11RepApiPart2.test.ts` for the above. Add: earnings owed equals `payoutService.getOwed(rep).owed` for the same rep (contract test); numbers rates equal the rep's `teamReport` row (contract test); bad status filter returns 400; calls-per-day count is right across a store-local midnight.

## Checks
generate, tsc, lint, unit, and `m7T11RepApiPart2.test.ts` against `ecommerce_cod_test_b` with `--runInBand --forceExit`. Report real pass/total. End with the DIGEST block.
