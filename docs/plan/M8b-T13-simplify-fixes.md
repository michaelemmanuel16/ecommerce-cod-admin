# M8b T13: /simplify fixes (one builder, lane K)

Start from `feature/m8b-meta-attribution` at `e5edc9ee` or later.

`git worktree add .claude/worktrees/m8b-k -b m8b/lane-k feature/m8b-meta-attribution`

Read first: repo `CLAUDE.md`, `docs/plan/M8b-W2-lanes.md` "Common rules" and "Notes from T01". Those rules apply here.

## DB rule (a builder broke this last round; do this FIRST)
1. Copy `backend/.env`, `backend/.env.test` and `frontend/.env*` from the main checkout.
2. BEFORE any prisma or jest command, edit the WORKTREE `backend/.env.test` AND `backend/.env` so that `DATABASE_URL` points at `ecommerce_cod_test_k`.
3. Also `export DATABASE_URL=...ecommerce_cod_test_k...` in every shell that runs prisma or jest.
4. Check with `grep DATABASE_URL backend/.env backend/.env.test` before you run anything.
5. Create `ecommerce_cod_test_k` (container `ecommerce-postgres-dev`), then run `npx prisma migrate deploy` on it.

NEVER run any command against `ecommerce_cod` or `ecommerce_cod_test`. Do not commit the `.env` files.

## Rules
- Quality changes only. Do not change behavior: same API output, same DB writes, same events sent.
- Every existing test must still pass without edits to its assertions. You may change only how a test builds its mocks, for example when a function now takes the loaded order instead of reading it.
- If a fix needs a behavior change or a test assertion change, SKIP it and say why in your report.
- No schema changes. No new migrations. Never call the real Meta API.
- One commit at the end: `refactor(M8b): /simplify fixes (COD-208)`. Do not push or merge.

## Fixes
Paths are under `backend/src` unless they start with `frontend/`.

1. **Sender N+1** (`services/metaCapiEventSender.ts`). The row loop calls `resolveMetaConfig(row.orderId)` per row, and each call reads the order again.
   - Load what `resolveMetaConfig` needs in the existing bulk order read: the latest FormSubmission's form, and `webhookConfig.trackingForm`.
   - Split `resolveMetaConfig` in `services/metaCapiService.ts` into a pure `metaConfigFromOrder(loadedOrder)` and the existing `resolveMetaConfig(orderId)`. The existing function loads the order, then calls the pure one.
   - Keep the D2 lookup order exactly as it is.
   - Memoize the config per form id inside one run, so each form's token is decrypted once.
   - Also use `Prisma.OrderGetPayload<...>` instead of the hand-written `SendOrder` type, and remove the `as any[]` cast.
2. **Purchase reads the order twice** (`metaCapiService.ts`, `fireCapiPurchaseEvent`). Select the relations from fix 1 in its first order read, and call `metaConfigFromOrder`.
3. **Sender skip lists**. Replace the three arrays `tooOld`, `deleted` and `noConfig` with one `Record<status, number[]>` and one loop that marks them. Remove `export` from constants that are used only in the file and in no test (grep `__tests__` first).
4. **Ad pull writes one row at a time** (`services/marketing/metaInsightsService.ts`, `pullAccountAds`). Run the upserts in `prisma.$transaction([...])` chunks of 200. Keep the upsert key and the data the same.
5. **Ad pull reads the account again**. `pullAccountAds` re-reads the account and decrypts the token after `pullAccount` has done both. Pass the loaded account and token in from `metaPullRunner.ts` or `pullAccount`. Keep the rule that an ad-pull failure never blocks or undoes the campaign pull. Do not make anything parallel.
6. **Insights paging loop written twice** (`fetchAdInsights` and `fetchCampaignInsights`). Extract one small paging helper, and keep `lookupStatuses` as it is.
7. **Dead bits in `metaInsightsService.ts`**:
   - Remove the `fallbackCurrency` parameter of `parseAdInsightRow` if no caller passes it.
   - Remove `adStatus: null` where `fetchAdInsights` always overwrites it.
8. **Graph version alias** (`metaCapiService.ts:~18`). `GRAPH_API_VERSION = ADS_GRAPH_API_VERSION` is a pure alias. Import the constant under one name, and update its users and tests' imports only.
9. **Status rule spread in 4 places** (`services/marketing/marketingFunnelService.ts`, `campaignData`).
   - Pass `tracked` (or `statusSource`) into `levelFields` and let it set `status` to null for untracked ad and ad set rows. Remove the `...(tracked ? {} : { status: null })` spreads.
   - Use the existing `campaignAds` variable instead of reading `adsByCampaign.get(key)` again.
   - Remove the no-op spread `{ ...ad, storeSpend: ad.storeSpend }`.
   - The output must be byte-for-byte the same: `marketingAdRows.test.ts` and the funnel tests must pass unchanged.
10. **`AdAcc` object built twice** (`services/marketing/marketingAdRows.ts`, `loadAdLevel`). Add one factory function and use it in both places.
11. **`FINISHED` list** (`marketingAdRows.ts:21`). Use `[...CLOSED, 'cancelled']` from `services/kpi/rates.ts`, which is the same list.
12. **Array copy on append** (`[...(map.get(k) ?? []), x]` in `marketingFunnelService.ts` and `marketingAdRows.ts`). Push into the existing array instead.
13. **Meta ID regex in 2 places**. Export one `isMetaId` (or `META_ID`) from `utils/attribution.ts` and use it in `services/metaAdsConnectionService.ts` `parseConversionId`.
14. **`buildAttribution({}, ...)` called only to read the quality** (`services/orderService.ts`).
    - Export `attributionQuality({ fbc, fbp, hasPhone })` from `utils/attribution.ts`. Use it inside `buildAttribution` and at that call site.
    - Also compute `buildAttribution` once where `createOrder` calls it twice.
15. **`KNOWN_FIELDS` repeats the attribution names** (`services/webhookService.ts`). Build those entries from `Object.keys(ATTRIBUTION_RAW_KEYS)`, or from the internal-name list it maps to. The set content must be the same.
16. **Webhook tracking-form shaping at 4 sites** (`webhookService.ts`). Fold `withTrackingForm` into `toApi`, or make one helper, and use one shared `include` constant. The API output stays the same.
17. **Split guard** (`services/orderStateMachine.ts` `move()`). The delivered branch checks `order.attributionQuality`, and `writeCapiEventRows` checks it again. Keep the check only in the helper. If the delivered branch uses the check to skip the extra history read, keep the early return and say so.
18. **Frontend types** (`frontend/src/services/marketing.service.ts`, `frontend/src/pages/marketing/CampaignsCard.tsx`). If the backend always sends `orders`, `delivered`, `adsets`, `unattributed` and `statusSource`, make them required and remove the guards that only exist for the optional case. Keep the rendered output the same.

## Skip (do not do)
- Phone normalizer reuse of `utils/phone.ts`. Do it ONLY if the T04 tests in `metaCapiService.test.ts` pass unchanged; otherwise skip and report.
- Queue boilerplate, `eventId` column, `metaConfirmed`/`metaDelivered` (planned for T08/T14), unattributed constants, CampaignsCard redesign or memo, outbox purge, attribution-shape redesign, Purchase IP/UA source, client/server fbc, parallel status batches, history read, dayRates once, new indexes.

## Checks (paste pass/fail lines)
- Backend: `npx prisma generate && npx tsc --noEmit && npm run lint`.
- Frontend: `npx tsc --noEmit && npm run lint`.
- Jest, `--runInBand --forceExit`, under `timeout 900`, with DATABASE_URL on `ecommerce_cod_test_k`:
  - `src/__tests__/unit`
  - every integration test file that covers a file you changed (at least `metaAdsConnection`, `webhookService`, and the funnel or campaigns tests if they are integration tests; grep for them).
- Vitest: `CampaignsCard.test.tsx`, `MetaAdsIntegration.test.tsx` and any other frontend test of a file you changed.
- Never the full suite.

## Report
Give:
- the sha;
- each fix number with done or skipped, and the reason for a skip;
- every check's output lines;
- the files changed;
- a confirmation that you ran nothing against `ecommerce_cod` or `ecommerce_cod_test` (show your `grep DATABASE_URL` output).
