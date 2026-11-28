# M8 wave 6, lane A: daily spend vs orders chart (COD-74, owner asked 2026-11-11)

Worktree `.claude/worktrees/m8-a`, branch `m8/lane-a`. Reset it to `feature/m8-marketing` (d4911a16) first. Test DB `ecommerce_cod_test_a`. **No schema changes.** Check `git branch --show-current` = `m8/lane-a` before you commit.

Read first: repo `CLAUDE.md`; the mockup `docs/mockups/v2/marketing.html` lines ~214-234 (the "Daily spend vs orders" card, legend, best day / worst day / average a day boxes); `backend/src/services/marketing/marketingKpiService.ts` (`spendInRange`, `dayRates`, `rateKey`, `moneyView`, `effectiveContext`, how orders placed are counted and how the range is cut in the store time zone); `marketingFunnelService.ts`; `controllers/marketingKpiController.ts`; `routes/marketingRoutes.ts`; `frontend/src/pages/marketing/*` (`Tiles.tsx`, `FunnelCard.tsx`, `blocks.ts`, `format.ts`) and the Marketing page file. Reuse; no new money math.

Out of scope (do not build, no placeholders): the "Agent found N things" cards (M11), ad-level data, a product filter on the chart.

## Commit 1 (backend): `GET /api/marketing/daily?from&to` (marketing:view)
`daily({ from, to })` in `marketingKpiService.ts`. One row per day in the range, in the store time zone, days with nothing included:
- `date` (YYYY-MM-DD), `spend` (MoneyView: store figure converted at **that day's** rate, account ₦ figure; `null` store figure + `waitingForRate: true` when that day has no rate), `ordersPlaced` (same count rule as the tile: non-digital, `createdAt` in that day), `costPerOrder` (₦ spend / orders, account currency when present, else store; `null` when 0 orders or 0 spend).
- `best` = day with the lowest `costPerOrder`, `worst` = highest (only days with spend and orders; `null` when none). `average` = { spend per day, orders per day } over all days in the range.
- The sum of the days' spend equals `/summary` spend for the same range (test it).
- Integration test on `_a`: 3 days, two different FX rates, one day with 0 orders → rows, best, worst, average exact; sum equals summary; tenant B spend/orders never appear; call rep 403.

## Commit 2 (frontend): `DailyCard.tsx` on the Marketing page
- Card "Daily spend vs orders", placed under the campaigns table, full width. Legend: "Spend (₦)" bars (pine token), "Orders" line (violet token), two y axes (spend left, orders right). Use `recharts` (already a dependency). The latest day's bar is the dark pine; others muted, like the mockup.
- Tooltip: "17 Oct · ₦520,000 · 91 orders" ("Today, 17 Oct" for today). A day waiting for a rate says "Waiting for FX rate".
- Under the chart, three boxes: Best day (date, "₦5,450 per order"), Worst day, Average a day (₦ spend, "85 orders"). Best/worst box hidden when `null`.
- Same date range control as the rest of the page; refetch on range change; include it in the page's refresh after a mapping save if the other blocks are refreshed there. No Meta account → page empty state as today (card not shown).
- Plain words, v2 tokens, light and dark, 1440 px and 760 px (chart fits the card width).
- Vitest: renders bars and line for the mocked days, best/worst/average text, `null` best hides the box, waiting-for-rate tooltip text.

Also: in `docs/plan/M8.md`, Backlog row "Ad-level data, hook and hold rate, ad drilldown, best and worst day chart": remove "best and worst day chart" and add a line under the tasks that the daily chart was added back on owner request 2026-11-11 (COD-74).

## Checks
Backend: `npx prisma generate && npx tsc --noEmit && npm run lint`, the new integration test plus `marketingKpi.test.ts` by name `--runInBand --forceExit` (time-box). Frontend: `npx tsc --noEmit && npm run lint`, the new and existing `pages/marketing` test files by name with `npx vitest run`. No full suites.

## Report
Two commits: `feat(M8): daily marketing spend and orders (COD-74)`, `feat(M8): daily spend vs orders chart (COD-74)`. Do not push. Reply: shas, files, check output, changes from spec and why.
