# M7 wave 4, lane A, fix round 1 (T19)

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a`, test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. One commit: `fix: My orders, My numbers and Earnings review fixes (COD-68, M7-T19)`. No schema change.

## Fixes
1. **Earnings: no invented amount.** In `RepEarningsPage.tsx` remove `GH₵${rewardProgress.reward?.amount || '300'}`. The target reward text uses `rewardProgress.tiers?.tier100?.amount`, formatted with `formatCurrency(amount, rewardProgress.currency)`. If `tiers` or `tier100` is null, show only "Target: {target} confirmed and delivered". If `target` is null, show "No target set".
2. **Earnings: no swallowed reward error.** Remove `.catch(() => null)` on `getRewardProgress`. Load it on its own (`Promise.allSettled` or a second try/catch). If it fails, the earnings data still shows, and the reward line shows "Could not load target reward" with a "Try again" button. Do not show "No target set" when the load failed.
3. **Earnings: no fixed 10%.** The upsell line sub-text becomes "Share of extra value on delivered orders". No percent in the browser.
4. **Earnings: one source for money values.** Use the server's `isOverpaid`, `overpaid` and `owed` only. Remove the browser fallbacks that compute them from `owed`. Remove the `'GHS'` fallback: pass `earnings.currency` (formatCurrency defaults to the store currency when it is empty).
5. **Numbers: remove "target 70%"** under Confirmation rate. Show "Confirmed ÷ assigned", the same as Today.
6. **Orders: names.** Use `personName` from `utils/people` for the customer name.
7. **Orders: one status label source.** In `STATUS_FILTER_OPTIONS` the `cancelled` option label is `getOrderStatusLabel('cancelled')`, not "Declined".
8. **Orders: left column.** Remove `statusLabel.split(' ')[0]`. The `wt` block shows the order number and the order date (`formatDate(o.createdAt, 'd MMM')`).
9. **Orders: placeholder.** The server does not search by area. The placeholder is "Name, phone or order #".
10. **Backend: one base commission.** In `backend/src/services/repService.ts` `getEarnings`, the open orders note uses `BASE_COMMISSION_AMOUNT` from `services/commissionService.ts`, not `settings.repPay?.baseCommission ?? '8.00'`. Remove the unused `settings` read if nothing else uses it. Update a backend test if one checks this note.

## Tests
Update `repEarnings.test.tsx`, `repNumbers.test.tsx`, `repOrders.test.tsx`:
- reward progress fails, earnings still show, reward line shows the error and "Try again" (item 2);
- `tiers: null` shows no amount (item 1); `tier100.amount: '450.00'` shows the formatted 450 (proves no literal);
- no "70%" on Numbers (item 5);
- cancelled filter option uses the shared label (item 7).

## Checks
Backend: generate, tsc, lint, unit (`npm run test:unit -- --forceExit`), and the rep earnings integration test file if one exists, against `ecommerce_cod_test_a` with `--runInBand --forceExit`. Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run src/__tests__/rep`. End with the DIGEST block.
