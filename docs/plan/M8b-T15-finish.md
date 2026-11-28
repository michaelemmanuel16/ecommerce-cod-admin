# M8b T15: finish the 5 follow-ups inside M8b (one builder, lane M)

Owner rule (2026-11-28): small findings are fixed inside the milestone, not sent to the backlog. These were COD-226..230.

Start from `feature/m8b-meta-attribution` at `d8a53623` or later.

`git worktree add .claude/worktrees/m8b-m -b m8b/lane-m feature/m8b-meta-attribution`

Read first: repo `CLAUDE.md`, `docs/plan/M8b-W2-lanes.md` "Common rules" and "Notes from T01", `docs/plan/M8b-T13-simplify-fixes.md` "DB rule". Those rules apply here. Your DB is `ecommerce_cod_test_m`. NEVER run any command against `ecommerce_cod` or `ecommerce_cod_test`. Show `grep DATABASE_URL backend/.env backend/.env.test` before the first prisma or jest command.

General rules: no schema change, no migration, never call the real Meta API (mock fetch), never print or log tokens, never the full suite, do not start dev servers, do not kill processes you did not start. Do not push or merge. One commit per fix, message `fix(M8b): <what> (COD-2xx)` or `refactor(M8b): ... (COD-230)`.

## Fix 1: COD-228 delete message for delivered/returned orders
`backend/src/services/orderService.ts` ~line 1601 (`softDeleteOrders`) and the single delete path.
- When the order status is `delivered`, `returned` or `digital_delivered` (check which of these exist and are not in `DELETABLE_STATUSES`): reason = `Delivered and returned orders cannot be deleted.`
- Every other blocked status keeps `Cancel or return the order first.`
- Same `httpStatus` 409 and `code`.
- Update the tests that assert the old text only where the test order is delivered/returned. Add one test per message. Check the frontend shows `reason` / `message` from the API, not its own hard-coded text (grep `Cancel or return`).

## Fix 2: COD-229 Purchase uses the order IP/UA columns first
`backend/src/services/metaCapiService.ts` `fireCapiPurchaseEvent` (~line 264-300). The M8b sender (`metaCapiEventSender.ts`) uses `order.clientIp` / `order.clientUserAgent` first, then the latest FormSubmission `ipAddress` / `userAgent`. Make Purchase use the same rule. Reuse one small helper for both if it removes duplication. Tests: order columns set -> they are sent; order columns null -> FormSubmission values are sent.

## Fix 3: COD-226 purge old CAPI outbox rows
- In the existing `backend/src/queues/metaCapiEventQueue.ts` processor (or one daily repeat job on the same queue, your choice, say which): per tenant (`forEachTenant`), delete `meta_capi_events` rows whose status is final (`sent`, `failed`, and every `skipped_*`) and `updatedAt` (or `createdAt` if no updatedAt) is older than 90 days. Never delete `pending` rows.
- Make 90 a named constant. Test-mode stub stays as it is.
- Tests: old final rows go; new final rows stay; old pending rows stay; other tenants' rows are not touched.

## Fix 4: COD-227 security low notes
1. **Attribution input checks** (`backend/src/utils/attribution.ts` and where it reads browser/webhook values). Keep a value only if it has the right shape, else store null:
   - `fbc`: `fb.<digit>.<digits>.<chars>`; `fbp`: `fb.<digit>.<digits>.<digits>`; max 500 chars each.
   - Meta ids (campaign / ad set / ad): digits only (use the existing `META_ID` / `isMetaId`).
   - utm fields and names: trim, max 255 chars.
   - Do not change attribution quality rules except that a dropped invalid value counts as missing.
   - Tests for each rule.
2. **event_source_url**: no code change. It goes only to the tenant's own pixel, and the browser pixel already sends the full page URL. Say this in the report.
3. **pixelId in the Graph API path** (`metaCapiService.ts`, where the URL is built, and where a checkout form's pixel id is saved): reject a pixel id that is not digits only. At save: 400 with a plain message. At send: skip with a log line (no token in the log). Tests.
4. **Conversion IDs** (`PATCH /api/meta-ads/accounts/:id/conversions`, `metaAdsConnectionService.ts` `parseConversionId`): confirm empty -> null, non-digits -> 400, and the account lookup is scoped to the caller's tenant (another tenant's account id -> 404). Add any missing test. Fix only if a check is missing.

## Fix 5: COD-230 one place for attribution shape and outbox write
- Find every place that builds the order attribution fields (orderService create paths, webhookService, checkout form submit, prepaid create in paymentSettlementService, bulk import, any other; grep `buildAttribution` and `attributionQuality`). Make them all call one function that returns the order data fields.
- Find every place that writes `meta_capi_events` rows (`writeCapiEventRows` in orderStateMachine and the create paths). All go through `writeCapiEventRows`; no other direct `metaCapiEvent.create*`.
- Add a static guard test (like the T06 status guard) that fails if a file other than the allowed one calls `metaCapiEvent.create` / `createMany`.
- Refactor only: same DB writes, same API output. Existing tests pass with no assertion change.

## Checks (paste pass/fail lines)
- Backend: `npx prisma generate && npx tsc --noEmit && npm run lint`.
- Frontend (if you touched it): `npx tsc --noEmit && npm run lint`.
- Jest `--runInBand --forceExit` under `timeout 900`, DATABASE_URL on `ecommerce_cod_test_m`: `src/__tests__/unit` plus every integration test file that covers a changed file (at least ordersMutationApi, metaAdsConnection, webhookService, the CAPI sender/queue tests, checkout form tests, orderStateMachine). Never the full suite.

## Report
sha of each commit; each fix done or not and why; check output lines; files changed; the `grep DATABASE_URL` output.
