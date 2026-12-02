# M7 wave 4, lane A: COD-68 task T19 (My orders, My numbers, Earnings pages)

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a` (holds waves 1 to 3 merged), test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. One commit. Frontend work; no schema change expected.

Read: `docs/plan/M7.md` row T19; `docs/prd/areas/08-rep-screen.md` F-760, F-761, F-762; the mockup `docs/mockups/v2/rep.html` (My orders, My numbers, Earnings); the T11 endpoints in `backend/src/routes/repRoutes.ts` (`/api/rep/orders`, `/api/rep/numbers`, `/api/rep/earnings`, `/api/rep/reward-progress`, pay ledger). The rep shell from T14 has placeholder routes for these three pages ("Coming in this release"). Replace them.

### T19
- My orders: list with search by order id, phone or name, and the status filter. Uses the one order id format and the one status label source (T13). Read-only (no upsell panel on My orders). Tapping an order opens the read view.
- My numbers: rank and rates exactly as the API returns them. Do not compute a rate in the browser.
- Earnings: owed, paid and the lines per order (base, upsell, reversal on a returned order). Owed below 0 shows "Overpaid GH₵X". Reward progress card from `/api/rep/reward-progress` ("Paid after month close" when reached). Pay ledger list (payout history).
- A new rep sees zeros and dashes, no errors.
- Wording says "delivery success", never "delivery rate".
- v2 tokens, light and dark mode, 360, 390, 760 and 1440 px.
- Vitest tests: search, overpaid text, reversal line, new-rep zeros.

## Checks
Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run <your test files>`. Backend only if you touched it. End with the DIGEST block.
