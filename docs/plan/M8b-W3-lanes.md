# M8b wave 3: three lanes after T02/T04/T05

All lanes start from `feature/m8b-meta-attribution` at `35de508d` or later (T01, T02, T04, T05 merged). Read first: repo `CLAUDE.md`, `docs/plan/M8b.md`, `docs/designs/meta-ad-attribution.md` (sections 4-6, Review sections 1-4, R2, R4, R6, R8), and your Linear issues (`linear issue view COD-### --no-pager`; the CLI is slow, give it up to 2 minutes). The Linear issue text is the authority for its task; this file adds rules on top.

Common rules: same as `docs/plan/M8b-W2-lanes.md` "Common rules" and "Notes from T01" (worktree per lane, own test DB, `cp -cR` node_modules if `npm ci` fails, `npx prisma generate` first, no schema changes, no push/merge, never the full suite, do not kill processes you did not start, do not start dev servers on 3000/5173, one commit per lane). NEVER call the real Meta API in code you run or in tests: mock `fetch` / the HTTP client.

---

## Lane E: T06 + T07 (COD-201, COD-202), one commit per task
Worktree `.claude/worktrees/m8b-e`, branch `m8b/lane-e`, DB `ecommerce_cod_test_e`. Do T06 first, commit, then T07, commit.

### T06 event row
1. In `orderStateMachine.ts` `move()`, inside the same transaction, after the `orderHistory` row: when `to` is `confirmed` write an `OrderConfirmed` row; when `to` is `delivered` write an `OrderDelivered` row. Use `tx.metaCapiEvent.createMany({ data: [...], skipDuplicates: true })`. `eventId = order-<orderId>-<eventName>`. `digital_delivered` sends nothing.
2. **New orders only (owner rule, D8):** write the row only when the order has `attributionQuality` set (not null). T02 sets it on every order created after this deploy, so older orders never send. Load the field with the order if `move()` does not have it. Test both cases.
3. `eventTime`: OrderConfirmed = now (the status change time). OrderDelivered = the latest of `deliveryDate` (the value this move writes, else the order's), the time the order last moved into `confirmed` (from `orderHistory`, if any) and `createdAt`; when `deliveryDate` falls on today in the store zone (`DEFAULT_TIME_ZONE`), use now.
4. D5: every create path that creates an order already in `confirmed` (at least `paymentSettlementService` prepaid create; grep for others, including bulk import) writes the OrderConfirmed row in the same transaction, with the same new-orders-only rule. Use one shared helper (e.g. `writeCapiEventRows(tx, order, eventName, eventTime)`) for both places.
5. Guard test: a static test that fails if any file under `backend/src` other than `orderStateMachine.ts` writes `status` in an `order.update` / `updateMany` / `upsert` data object (allow the create paths from step 4 and filters in `where`). Report the list it allows.
6. Tests (in `orderStateMachine.test.ts` or a new file): row in same tx; delivered → returned → delivered gives no error and 1 row; old import with an old `deliveryDate` gives a row whose eventTime is the old date (the sender later marks it `skipped_too_old`); prepaid create writes OrderConfirmed; order with null `attributionQuality` writes nothing.

### T07 sender
1. New `backend/src/queues/metaCapiEventQueue.ts`, shaped like `metaPullQueue.ts` (test-mode stub, Bull queue, repeat job every 5 minutes, setup function registered where `setupMetaPullCron` is). The processor runs `forEachTenant`.
2. Per tenant, load rows `status = pending` and (`nextAttemptAt` null or due), ordered by `eventTime`, up to 1000. For each row, before batching:
   - `eventTime` older than 7 days → `skipped_too_old`.
   - order soft-deleted (`deletedAt` set) → `skipped_deleted` (final, never reset).
   - `resolveMetaConfig(orderId)` null → `skipped_no_config`.
3. Group the rest by pixel (pixelId + token), up to 1000 events per request. Event: `event_name` (OrderConfirmed / OrderDelivered), `event_time` (seconds), `event_id`, `action_source` = `website` only when the order has both `clientUserAgent` and `eventSourceUrl` (then also send `event_source_url`), else `system_generated`. `user_data` = `buildUserData` with the order's customer, `fbp`, `fbc`, `clientIp` / `clientUserAgent` (fall back to the latest FormSubmission's ip/ua when the order columns are null), `country` from the config, `externalId` = customer id. `custom_data` = `value` (COD amount as the existing Purchase does it: `Money` → number at the boundary), `currency` (config currency, else 'GHS'), `content_ids: [config.productId]`, `content_type: 'product'`, `order_id` (string order id). `test_event_code` when the config has one.
4. Send with a batch version of the existing `postCapiEvent` in `metaCapiService.ts` (add `postCapiEvents(pixelId, token, events, testEventCode)`; keep `postCapiEvent` working). Success → `sent`, `sentAt`, `fbtraceId`. Failure → `attempts + 1`, `lastError` (plain words, no token), `nextAttemptAt` = now + exponential backoff (1, 2, 4, 8 min); after the 5th failed try → `failed`. Meta error code 190 → mark that batch's rows `failed` with `lastError = 'token invalid'` at once, and log one warning per tenant per run.
5. Tests: batch built with mixed rows (one row with no user agent goes `system_generated` and does not fail the batch); too old; deleted final; no config; 5 tries then failed; 190; tokens never in logs or `lastError` (logger spy); grouping by pixel.

---

## Lane F: T09 ad-level pull (COD-204)
Worktree `.claude/worktrees/m8b-f`, branch `m8b/lane-f`, DB `ecommerce_cod_test_f`.
- Extend `services/marketing/metaInsightsService.ts` / `metaPullRunner.ts`: after the campaign pull, pull `level=ad` daily rows for the same window (yesterday plus the 3-day re-pull) into `MetaAdSpendDay`, upsert on `(adAccountId, adId, date)`.
- Fields: campaign/ad set/ad ids and names, spend, impressions, link clicks, purchases (same action type the campaign pull counts), and when the account has `confirmedConversionId` / `deliveredConversionId` set, `metaConfirmed` / `metaDelivered` from `offsite_conversion.custom.<id>` actions (0 when the IDs are null; T08 fills them later).
- Include every ad status: `filtering` on `ad.effective_status` IN all statuses, ARCHIVED and DELETED included. Store `adStatus` (effective_status) from wherever Meta returns it (insights field or one `/ads` lookup per account; say which).
- Money stays Decimal; currency as the campaign rows store it. A failure in the ad pull must not undo or block the campaign pull (log it like the campaign pull does).
- Tests (mocked Meta): ad rows for a day sum to the campaign row; a DELETED ad keeps its spend; paging followed; conversion counts read only when IDs are set; re-pull updates, not duplicates.

---

## Lane G: T10 campaign rows service (COD-205)
Worktree `.claude/worktrees/m8b-g`, branch `m8b/lane-g`, DB `ecommerce_cod_test_g`. Backend only (T11 builds the UI after this).
- Follow the COD-205 text exactly (rows, Unattributed, Status steps 1-8). Extend `marketingFunnelService.campaigns()`; reuse `maxCpaRaw`, `campaignStatus` constants, `LOW_DATA_CLOSED_ORDERS`, `WINNING_PERCENT_OF_MAX_CPA`, money/rate helpers. Keep existing fields so the current Campaigns card still works; add `adsets[]` (each with `ads[]`) under each campaign row, the new numbers (`orders`, `delivered`, `costPerDelivered`, `lowData`) on every level, and an `unattributed` row.
- Spend per ad set / ad comes from `MetaAdSpendDay` (store currency, each day at its own rate, as campaigns do). Orders by `Order.metaAdId` (non-deleted, not digital, created in the range), rolled up through the ad's ad set and campaign from `MetaAdSpendDay`. Unattributed orders = orders in the range with `metaAdId` null and (`fbc` or `fbp` set, or `utmSource` in facebook / fb / ig / instagram / meta, case-insensitive), plus orders whose `metaAdId` matches no `MetaAdSpendDay` row of the tenant. Unattributed spend = campaign-level spend (`MetaSpendDay`) minus the sum of ad-level spend for the same campaigns and days (never below 0).
- Status per COD-205 on all three levels. Keep the old Meta CPA and Max CPA columns.
- Tests: the fixtures in COD-205 "Done when" (sums at every level, each Status branch incl. low data, open orders, spend with 0 orders, low-Meta-CPA junk ad = Over max CPA).
