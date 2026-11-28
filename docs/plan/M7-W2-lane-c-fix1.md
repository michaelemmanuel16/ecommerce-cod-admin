# M7 wave 2, lane C, fix round 1: COD-68 T21

Lane C. Worktree `.claude/worktrees/m7-c`, branch `m7/lane-c`, test DB `ecommerce_cod_test_c`. Read `docs/plan/M7-agy-rules.md` first. No schema change. One commit on top of e468150c.

Review of e468150c found that two of the new settings save but change nothing. Fix these items:

1. **Default days to pay does nothing.** `resolveDaysToPay()` in `backend/src/services/orderPaymentTag.ts` already takes a `config` argument, but no caller passes it. Read `defaultDaysToPay` from the operations settings (the same place `getOperationsSettings` reads it) and pass it:
   - `agingService.loadDaysToPay` (both calls at lines ~69-70) and the `late(...)` call at ~134.
   - `deliveryPartnerAdminService`: a new partner with no `daysToPay` gets the Settings default, not the constant 7 (lines ~75 and ~199).
   - Keep 7 as the fallback when Settings has no value. Update the stale comment on `resolveDaysToPay`.
2. **Low stock cover days does nothing.** `productService.ts` uses the constant `DEFAULT_LOW_STOCK_DAYS` (lines ~124, ~208) when a product has no `lowStockDays`. Use the Settings `lowStockCoverDays` there, with 14 as the fallback. Read the setting once per request, not once per product.
3. **Remove the invented alias** `lowStockDaysOfCover` everywhere (service, parser, types, tests). One key name: `lowStockCoverDays`.
4. **Remove the string to number coercion** you added in `parseOperatingHours`. The API takes numbers only, as before.
5. **`defaultDaysToPay` must be 1 or more** (`resolveDaysToPay` ignores 0, so 0 would silently mean 7). Reject 0 with the same 400 error. Both new keys must be whole numbers (reject 2.5). Update the unit tests.
6. Tests:
   - Integration: set `defaultDaysToPay` to 3 in Settings; a partner without its own value shows orders delivered 4 days ago as overdue (use the existing aging/overdue test setup).
   - Integration: set `lowStockCoverDays`; a product with no `lowStockDays` flags low stock by that value.
   - Unit: whole number and 0 rejections.

## Checks
generate, tsc, lint, unit, and these integration files against `ecommerce_cod_test_c` with `--runInBand --forceExit`: kpiTimeToFirstCall plus the aging/overdue and product tests you touched. Frontend: tsc, lint, vitest for SettingsOperations and Settings. End with the DIGEST block.
