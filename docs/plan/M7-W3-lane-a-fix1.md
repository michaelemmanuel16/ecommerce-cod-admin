# M7 wave 3, lane A, fix round 1 (T14, T15, T16)

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a`, test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. Frontend only. One commit: `fix: rep shell, Today and Queue review fixes (COD-66, M7-T14, M7-T15, M7-T16)`. Do not touch `CallCard.tsx` or `RepCallPage.tsx` (lane B).

## Fixes
1. **Flag gate.** `RepGate` in `App.tsx` must also check `features.repApp`. Flag off: `/rep/*` redirects to `/` for every role. Add a vitest test: flag off, `/rep/today` does not render the rep shell.
2. **Delete `pages/rep/RepApp.tsx`.** It is now only a re-export of `RepShell`, and nothing imports it.
3. **Phone shows as typed (F-751).** In `PhoneDisplay.tsx` the number text is always the raw value as typed. Do not reformat a valid number. The normalised value is used only for the `tel:` and `wa.me` links and for copy. Keep the "Check number" tag. Update the test.
4. **No invented amounts on Today.** Remove the fixed fallbacks `'GH₵300'` and `'GH₵500 + paid day off'`. The tier labels come only from `rewardData.tiers`. When `tiers` is null, do not show the tier row. Format the bonus with `formatCurrency(amount, currency)`, not by gluing the currency code to the number.
5. **Remove "· target 70%"** from the Confirmation rate tile. No setting holds that target. Keep "Confirmed ÷ assigned".
6. **No swallowed errors on Today and Queue.**
   - Today: remove `.catch(() => null)` on `getRewardProgress` and the empty `catch`. On a failed load, show an error state with a "Try again" button. Do not show "No target set" or zeros when the load failed.
   - Queue: remove the empty `catch` in `fetchQueue`. On a failed load, show an error line with "Try again" in the list. Do not show "Queue is clear" when the load failed. A failed 60-second background refresh may keep the old list, but it shows a small "Could not refresh" note.
   - `useRepSummary` (badge counts) may keep the old counts on a failed refresh. Leave it.
7. **Queue: no invented defaults.** Remove `?? 15` and `?? 30`. Before data loads there are no rows, so no timer needs them.
8. **Queue money.** `GH₵{order.totalAmount}` becomes `formatCurrency(order.totalAmount)` (store currency).
9. **Small clean-ups.**
   - `clsx('tag', targetReached ? 'ok' : 'ok')` becomes `'tag ok'`.
   - Remove the empty `<div className="ins2" id="insights" />`.
   - Names: use `personName` from `utils/people` where the code builds `firstName + lastName` (RepShell, RepQueuePage).

## Tests
Update `repShell.test.tsx`, `repToday.test.tsx` and `repQueue.test.tsx`:
- flag off redirect (item 1);
- phone shows as typed (item 3);
- Today with `tiers: null` shows no tier row and no fixed amount (item 4);
- Today load error shows the error state, not "No target set" (item 6);
- Queue load error shows the error line, not "Queue is clear" (item 6).

## Checks
Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run src/__tests__/rep src/__tests__/shell`. End with the DIGEST block.
