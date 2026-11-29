# M7 wave 4, lane B: COD-69 task T23 (rep end-to-end test)

Lane B. Worktree `.claude/worktrees/m7-b`, branch `m7/lane-b` (holds waves 1 to 3 merged), test DB `ecommerce_cod_test_b`. No schema changes. Tests only: do not change app code. If the run shows a real bug, keep the test, add a comment `// BUG: <one line>`, and report it under `open:`. Read `docs/plan/M7-agy-rules.md` first. One commit.

Read: `docs/plan/M7.md` row T23 and "Done when"; the existing Playwright setup (`playwright.config.ts`, `e2e/helpers/`, `e2e/02-order-management.spec.ts`).

### T23: new spec `e2e/11-rep-call-flow.spec.ts`
- Flow: a rep logs in, opens Today, goes to the Queue, opens an order, confirms it with an upsell (bigger package or an add-on), sees the toast "GH₵8 plus GH₵X if delivered" and the next order open. Then (as admin, through the API is fine) the order is delivered, and the rep's Earnings page shows GH₵8 base plus 10% of the extra value as earned.
- Run it twice: desktop (1440 px) and phone (390 px, `hasTouch`).
- Seed: a tenant with the flag `features.repApp` on, one rep, one admin, a checkout form with package tiers and an add-on, and pending orders assigned to the rep. Write the seed as a helper in `e2e/helpers/` that uses the API or a ts script against YOUR lane test DB only. No dev or production database.
- Servers for the run, on lane ports (do not use 3000 or 5173, other lanes may run there): backend with `PORT=3102` and `DATABASE_URL` set on the command line to your lane test DB (read the URL from `backend/.env.test`; do not edit any `.env` file), WhatsApp and SMS sends disabled or stubbed; frontend with `VITE_PROXY_TARGET=http://localhost:3102 npx vite --port 5182`; Playwright with `E2E_BASE_URL=http://localhost:5182`. Stop both servers at the end.
- Never send a real WhatsApp or SMS. If the auto-confirm sender is on, turn the tenant setting off in the seed.

## Checks
`npx playwright test e2e/11-rep-call-flow.spec.ts` passes for both viewports (report pass/total). Also backend tsc and lint if you added a ts seed script. End with the DIGEST block.
