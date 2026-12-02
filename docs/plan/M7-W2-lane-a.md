# M7 wave 2, lane A: COD-65 tasks T10, T13

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a` (already holds wave 1 merged), test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. One commit per task.

### T10: rep API part 1
- New `/api/rep/*` routes (rep sees only own rows; manager/admin may pass `?repId=`): shell summary (counts for the nav badges), Today (calls done, confirmed, upsell extra, time to first call from T05, target progress from M6 targets, "No target set" when none), queue (tabs: New, Call back, Said NO, Not reachable; wait timer values computed on the server with T05 open-hours rules; call-back due flag), call card (order, customer with risk fields, items, packages for upsell, last calls, next queue order id).
- An order reassigned away leaves the queue at once; an auto-confirmed order leaves it.
- One-save guard: two reps saving one card, the second gets 409 "Already handled" (use the order `updatedAt` or a version check inside the call outcome transaction from `callService`; do not write a second outcome path).
- Integration tests for each rule, with two reps to prove row scope.

### T13: rep home and clean-up
- Read the M7 row T13. Behind flag `features.repApp` (default off since M3-T33): when on, a rep login lands on the rep Today route; old rep routes (dashboard config, Earnings History, Mobile view) redirect. Remove `salesRepConfig`, the Earnings History route and page, the rep Mobile view and the rep onboarding tour, only where the flag-on path replaces them; keep behaviour for flag off unless the row says remove.
- One order id format and one status label source used by rep, admin and agent screens (frontend and backend). Add a test that fails if a second formatter exists (grep-style test like the existing single-writer test for stock).
- Frontend checks apply.
