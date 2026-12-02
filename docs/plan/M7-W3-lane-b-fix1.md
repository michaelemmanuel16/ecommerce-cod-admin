# M7 wave 3, lane B, fix round 1 (T17, T18, T20)

Lane B. Worktree `.claude/worktrees/m7-b`, branch `m7/lane-b`, test DB `ecommerce_cod_test_b`. Read `docs/plan/M7-agy-rules.md` first. No schema change. One commit: `fix: call card review fixes (COD-67, M7-T17, M7-T18, M7-T20)`. Do not edit the router, the rep shell or any file under `frontend/src/pages/rep/` except `RepCallPage.tsx` (lane A owns them).

## Fixes
1. **Pay numbers come from the server, not from the browser.**
   - Backend: the call card endpoint (`getCallCard` in `backend/src/services/repService.ts`) adds `pay: { baseCommission, upsellPercent }`. `baseCommission` is `Money.toApi(BASE_COMMISSION_AMOUNT)` and `upsellPercent` is `UPSELL_COMMISSION_RATE` times 100, both imported from `services/commissionService.ts`. Do not add new constants or defaults.
   - Frontend: remove every literal `GH₵8` and the `* 0.1` in `CallCard.tsx`. The toast, the live box and the "You still earn" line use `card.pay`. The live box preview computes the reward in cents from `card.pay.upsellPercent`.
   - Integration test in `repApiPart1.test.ts`: the card returns `pay.baseCommission === '8.00'` and `pay.upsellPercent === 10`.
2. **Toast money.** Remove the `parseFloat` and the hard-coded `'GHS'`. Use `formatCurrency(value)` with the store currency for the base and the server `upsell.estimatedReward`. Texts stay "You earn {base} if delivered" and "{base} plus {X} if delivered".
3. **Toast for the other outcomes.** Do not repeat the button text. Use "Call saved: not reachable", "Call back set for {time}", "Call saved: declined", "Call saved: wrong number".
4. **Types.** `CreateCallData.outcome` is `CallOutcome` (the enum now has the new values). Remove `| string`. Fix the callers if tsc asks.
5. **Do not change the phone links now.** Opus swaps them for the shared phone display when the lanes merge. Leave `tel:` and `wa.me` as they are.

## Tests
- Update `CallCard.test.tsx` and `CallCardUpsell.test.tsx` so the mock card has `pay`. Add one test: with `pay.baseCommission: '10.00'` and `upsellPercent: 5`, the live box and the toast show the 10.00 base and the 5% reward (proves no literal is left).
- Backend integration: `repApiPart1.test.ts` against `ecommerce_cod_test_b`.

## Checks
Backend: generate, tsc, lint, unit (`npm run test:unit -- --forceExit`), `repApiPart1.test.ts` with `--runInBand --forceExit`. Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run src/__tests__/components/CallCard.test.tsx src/__tests__/components/CallCardUpsell.test.tsx src/__tests__/pages`. End with the DIGEST block.
