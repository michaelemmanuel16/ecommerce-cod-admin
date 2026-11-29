# M7 wave 5, T24: /simplify fixes (COD-69)

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a` (at feature branch 9ba6d73a), test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. No schema change. **No behaviour change**: every fix keeps the same API responses, the same UI text and the same rules. One commit: `refactor: M7 simplify review fixes (COD-69, M7-T24)`.

If a fix turns out to change behaviour or needs a large change outside these files, skip it and list it under `open:`.

## Backend
1. **One upsell commission rule.** Add `upsellCommissionFor(extraValue)` in `services/commissionService.ts` (= `roundHalfUp(mul(extraValue, UPSELL_COMMISSION_RATE), 2)`). Use it in `commissionService.ts` (~line 72), `upsellService.ts` (~line 390 preview and ~line 456), and `commissionBackfillService.ts` (~line 137). No other copy of that formula is left.
2. **Names.** Use `fullName` from `utils/nameUtils.ts` where a name is built by hand: `autoConfirmService.ts` (~line 87), `callService.ts` (~line 556 `repName`), `notificationService.ts` (customer name), `publicOrderController.ts` (`customerName`). Keep the same fallback text each site uses today.
3. **Money out of upsellService.** Values returned in API responses that use `.toFixed(4)` or `.toFixed(2)` go through `Money.toApi`. Do NOT change values written to the database. Check each site: if it is a DB write, leave it. If an existing test expects 4 decimals in a response, that is a contract change: skip and report it under `open:`.
4. **autoConfirmService.** `Number(order.codAmount) > 0` becomes a `Money` check (`Money.parse(...).gt(0)` or the existing helper). Drop the unused `orderItems` include; use `select` for the customer fields that are read.
5. **Parallel queries in repService.ts.**
   - `getCallCard`: run `getUpsellOptions`, the previous orders query and the next order query with `Promise.all`.
   - `getRewardProgress`: move the user lookup into the existing `Promise.all`.
   - `getEarnings`: move the `openOrdersCount` count into the existing `Promise.all`.
6. **getQueue select.** `orderItems: { include: { product: true } }` becomes a `select` of only the fields the mapper reads (quantity and product name, and anything else it uses).
7. **Add-ons in one query.** In `upsellService.ts`, replace the per-add-on `tx.formUpsell.findUnique` (~line 367) with one `findMany({ where: { id: { in: ids } } })`, and the per-add-on `upsellLine.create` (~lines 417-430) with `createMany` if nothing reads the created rows back; otherwise keep the creates.
8. **Jobs without N+1.**
   - `queueAlertService.ts` `checkQueueWaitAlerts`: load the recipients once per run, load the existing `queue_wait_alert` notifications for the candidate orders once into a `Set`, then create only the missing ones. Add `createdAt: { lte: now - alertMinutes }` to the waiting-orders query as a lower bound (working minutes never exceed wall-clock minutes); keep the working-minutes filter in JS.
   - `notificationService.ts` `checkAndNotifyLateCallbacks`: load existing late-callback notifications for the candidates once into a `Set` instead of a `findFirst` per candidate. Filter `callbackAt < now` in the query if the schema allows it.
   - The existing tests for these jobs must pass unchanged.
9. **Operating hours read in one place.** `queueAlertService.ts` (~line 59) and `adminService.ts` (~lines 227-236) use `readOperatingHours` like `repService.ts` does. Remove their `as any` casts. Keep the same defaults.

## Frontend
10. **WhatsApp links.** Use `whatsappUrl()` from `utils/whatsapp.ts` (pass the normalised number) in `CallCard.tsx`, `PhoneDisplay.tsx`, `RepOrdersPage.tsx`, `RepQueuePage.tsx` and `CustomerDetails.tsx`. Remove the hand-built `https://wa.me/` strings and the `replace(/\D/g,'')` next to them. Remove `phoneDigits` from `utils/phone.ts` if nothing uses it after this.
11. **CallCard.** Import `formatOrderNumber` from `utils/orderNumber` (not the `orderNumber` alias from `pages/orders/model`). Use `getOrderStatusLabel` instead of `ORDER_STATUS_LABELS[...] ?? status`.
12. **Names.** Use `personName` from `utils/people` in `CommandPalette.tsx` and `CustomerModal.tsx` where the M7 diff builds a name by hand.
13. **One rep page frame.** Add `pages/rep/RepPageFrame.tsx`: renders the `section.view.on` with the `.head` (title, sub) and its children, and a `RepLoadState` part for the loading card and the error card with "Try again". Use it in `RepNumbersPage`, `RepEarningsPage` and `RepTodayPage` (and `RepOrdersPage` head) so the head and the loading/error cards are written once. Same text, same test ids, same classes.
14. **RepEarningsPage load.** Replace `Promise.allSettled` around self-catching functions with `await Promise.all([loadEarnings(), loadRewardProgress()])` where both are named functions that catch. After the guard (`if (!earnings) return ...`), use `earnings.x` directly; remove the `?? '0.00'` fallbacks the guard already excludes. `Number(earnings.paid) > 0` uses `parseMoney` from `utils/money.ts`.
15. **One panel breakpoint.** Export `REP_PANEL_BREAKPOINT = 1100` from `pages/rep/queueHelpers.ts` and use it in `RepQueuePage.tsx` and `RepOrdersPage.tsx` instead of the literal 1100.
16. **Queue effect.** In `RepQueuePage.tsx` the effect that sets the timers and socket listeners must not re-run on every keystroke: keep `searchQuery` (and the tab if needed) in a ref read by the fetch, so the effect depends only on mount/tab.
17. **RepTodayPage.** `x ? formatCurrency(x, c) : formatCurrency(0, c)` becomes `formatCurrency(x ?? 0, c)`. Move the two `Intl.DateTimeFormat` objects to module-level constants.

## Not in scope (do not do)
AI-agent rule consolidation, the state machine void branches, splitting repService.ts, backend phone validators, CSS breakpoint tokens, deleting the payouts endpoint, removing the Inbox placeholder, QueueCallPanel.

## Checks
Backend: generate, tsc, lint, unit (`npm run test:unit -- --forceExit`), and integration against `ecommerce_cod_test_a` with `--runInBand --forceExit` for: `m7T11RepApiPart1.test.ts` or `repApiPart1.test.ts` (whichever exists), `m7T11RepApiPart2.test.ts`, `m7MilestoneRules.test.ts`, and every integration test file whose name matches upsell, commission, autoConfirm, queueAlert or notification. Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run`. End with the DIGEST block.
