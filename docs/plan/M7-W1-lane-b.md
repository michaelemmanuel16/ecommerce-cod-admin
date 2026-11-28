# M7 wave 1, lane B: COD-64 T06 and COD-65 T12

Lane B. Worktree: `.claude/worktrees/m7-b`. Branch `m7/lane-b`. Test DB `ecommerce_cod_test_b`. No schema changes (the T01 migration already added the customer risk fields).

Read `docs/plan/M7-agy-rules.md` first. Tasks, in order, one commit each:

### T06: refusal rule service (COD-64)
- Update customer counters (`deliveredOrders`, `refusedOrders`) on delivered, failed and returned order outcomes, from the existing order side-effect path (`orderSideEffects.ts` / `orderStateMachine.ts`). Idempotent per order outcome: the same order moving twice counts once; a correction (returned -> delivered) moves the count, never double counts.
- 1 refusal: no change. 2: `riskLevel=high`. 3: `codBlocked=true`, and the customer's next new order gets `requiresManualCall=true` (also skip auto-confirm for that order if an auto-confirm check exists; lane A builds auto-confirm, so expose a small helper `customerNeedsManualCall(customer)` that lane A can call later).
- `POST /api/customers/:id/cod-override` {allow: boolean, note: string required} for owner, admin, manager only: stores who, when and why (`codOverride*` fields), restarts the refusal count at 0, clears the block when allow=true.
- Unit and integration tests for every rule above.

### T12: calls stats, upsell leaderboard, rep inbox events (COD-65)
- `/api/calls/stats` returns the five outcomes Confirmed, Not reachable, Call back later, Declined, Wrong number, plus "Other" for legacy rows.
- Upsell leaderboard tab in the existing `leaderboardService`: rank reps by active `UpsellLine` extra value in the period; zero rows give an empty list (the UI shows the empty state).
- Rep inbox basic events via `notificationService`: late call-back (call-back time passed, order still open) and new assigned order. A rep's inbox list returns only their own rows (test with two reps).
