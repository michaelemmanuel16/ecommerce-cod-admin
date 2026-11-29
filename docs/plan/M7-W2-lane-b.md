# M7 wave 2, lane B: COD-65 task T11

Lane B. Worktree `.claude/worktrees/m7-b`, branch `m7/lane-b`, test DB `ecommerce_cod_test_b`. No schema changes. Read `docs/plan/M7-agy-rules.md` first. One commit.

### T11: rep API part 2
- `/api/rep/orders` (my orders, search by id, phone, name; status filter), `/api/rep/numbers` (rank and rates from the M1 KPI service only: no second success-rate formula; contract test), `/api/rep/earnings` (lines per order: base + upsell - paid; a returned order shows a reversal line; owed below 0 returns `overpaid` with the amount), `/api/rep/reward-progress` (M6 tiers via `rewardService`; target reached shows "Paid after month close"), pay ledger read (the M5 payout history the rep owns).
- "Delivered from confirmed" uses closed confirmed orders (R3).
- New rep with no data returns zeros, not errors. Rep sees own rows only (two-rep test).
- Fixture check: Adwoa earnings = 2,024 + 610 minus payouts in the fixture.
