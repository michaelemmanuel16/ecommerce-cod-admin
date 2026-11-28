# M8b wave 2: three lanes after T01

All lanes start from `feature/m8b-meta-attribution` AFTER the T01 merge (it has the new schema). Read first: repo `CLAUDE.md`, `docs/plan/M8b.md`, `docs/designs/meta-ad-attribution.md` (sections 1-4, D2, D4). No schema changes in any lane. If you think you need one, stop and say so in your report.

Common rules:
- Worktree + branch as named per lane: `git worktree add .claude/worktrees/<wt> -b <branch> feature/m8b-meta-attribution`. Copy `backend/.env`, `backend/.env.test`, `frontend/.env*` from the main checkout. Install with `npm ci` only if `node_modules` is missing.
- Own test DB per lane (container `ecommerce-postgres-dev`, user `ecommerce_user`, password in `backend/.env.test`). Bring it to the branch's migrations with `npx prisma migrate deploy` first; drop/recreate it if broken. Never touch `ecommerce_cod` or `ecommerce_cod_test`.
- `npx prisma generate` before `tsc`. Checks: backend `npx tsc --noEmit && npm run lint`; frontend `npx tsc --noEmit && npm run lint`; Jest unit tests plus the test files you touched, `--runInBand --forceExit`, wrapped in `timeout 900`; Vitest only for files you touched. Never the full suite.
- Money stays Decimal (`utils/money`). Tokens and secrets are never logged.
- Never push, never merge, never touch staging or production. Do not kill processes you did not start.
- One commit per lane. Report: sha, every check's pass/fail output, files changed, deviations with reasons.

---

## Lane B: COD-197 task T02 (capture at intake)
Worktree `.claude/worktrees/m8b-b`, branch `m8b/lane-b`, DB `ecommerce_cod_test_b`.

Goal: every new order stores its ad data in the T01 columns. New orders only; no backfill.

1. New pure helper `backend/src/utils/attribution.ts`:
   - `type AttributionInput = { fbc?, fbp?, fbclid?, utmSource?, utmMedium?, utmCampaign?, utmTerm?, utmContent?, clientIp?, clientUserAgent?, eventSourceUrl? }` (all `string | null | undefined`).
   - `buildAttribution(input, { now: Date, hasPhone: boolean })` returns the Order fields: trims; clamps each string (reuse the limit idea of `clampTracking` in `publicOrderController.ts`; move `clampTracking` into this helper and import it back there if that is cleaner); builds `fbc = fb.1.<now ms>.<fbclid>` only when fbc is missing and fbclid is present; keeps `clientIp` only when `net.isIP()` accepts it; keeps `eventSourceUrl` only when it parses as an http(s) URL; sets `metaCampaignId` / `metaAdsetId` / `metaAdId` from `utmCampaign` / `utmTerm` / `utmContent` only when the value is all digits, 6-20 long; sets `attributionQuality`: `full` when fbc or fbp is present, else `phone_only` when hasPhone, else `none`.
   - Unit tests for every rule above.
2. Webhook intake (`webhookService.processOrdersFromWebhook`): read each key from the mapped data first (internal names `fbc`, `fbp`, `fbclid`, `utmSource`, `utmMedium`, `utmCampaign`, `utmTerm`, `utmContent`, `clientIp`, `clientUserAgent`, `eventSourceUrl`), else from the raw payload keys `fbc`, `fbp`, `fbclid`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `client_ip`, `client_user_agent`, `event_source_url`. Add those internal names to `KNOWN_FIELDS` so they do not land in the notes. NEVER use the HTTP request's own IP or user agent for a webhook order (that is the sender's server, not the buyer). Pass the result and `webhookConfigId = webhookConfig.id` to `orderService.createOrder` (extend `CreateOrderData`, e.g. `attribution?` + inside `webhook`). Tests in `webhookService.test.ts`: keys read after mapping, raw keys fallback, webhookConfigId saved, request IP ignored, attribution keys not in notes.
3. `orderService.createOrder` for every other source (manual by rep, bulk import, MCP): no click data; set `attributionQuality` with `buildAttribution({}, { hasPhone })` (so `phone_only` when the customer has a phone). Do not change anything else in those paths.
4. CodAdmin checkout, COD path: `publicOrderController.createPublicOrder` reads `req.body.attribution` (`{ utmSource..utmContent, fbclid, eventSourceUrl }`) plus the existing `fbp` / `fbc`; uses `req.ip` and `user-agent` for `clientIp` / `clientUserAgent` (check `trust proxy` is set in the Express app so `req.ip` is the buyer, not nginx; report what you find). `createCodCheckoutOrder` writes the fields on the order.
5. CodAdmin checkout, Paystack path: the controller stores the attribution in `PendingCheckout.attribution` (T01 column); `paymentSettlementService` copies it (plus the existing fbp/fbc/ip/ua) onto the order it creates. Test it.
6. Frontend capture (`frontend/src/utils/pixelTracking.ts` / `lib/orderPayload.ts` / `services/public-orders.service.ts`):
   - On the hosted checkout page, read `fbclid` and `utm_*` from the page URL at load, keep them in `sessionStorage` for the visit (wrap in try/catch; works without storage), and send them in `attribution` with the order. `eventSourceUrl` = the page URL.
   - Embed: `lib/embedSnippet.ts` builds an iframe. Change the snippet so it passes the HOST page's `fbclid`, `utm_*`, its URL (as `src_url`) and the host page's `_fbp` / `_fbc` cookies into the iframe `src` query. The checkout page then prefers those values (host page URL as `eventSourceUrl`, host cookies when its own are missing). Keep the slug escaping as it is. Update the snippet tests.
   - Vitest for the read/persist and the embed parameter forwarding.

Done when: `webhookService.test` and the new tests pass; a COD checkout order, a Paystack-settled order and a webhook order all store the fields (show the test names).

---

## Lane C: COD-199 task T04 (phone normalizer + one Meta config lookup)
Worktree `.claude/worktrees/m8b-c`, branch `m8b/lane-c`, DB `ecommerce_cod_test_c`.

Only `backend/src/services/metaCapiService.ts` and its tests (plus a new small util file if you want one).

1. `normalizePhone(phone, country)` → E.164 digits or undefined. Strip all non-digits first. `country` is the config form's `country` text (e.g. "Ghana", "Nigeria"; case and spaces ignored).
   - Ghana (233): `0` + 9 digits → `233` + 9; exactly 9 digits → `233` + 9; `233` + 9 digits → kept.
   - Nigeria (234): `0` + 10 digits → `234` + 10; exactly 10 digits → `234` + 10; `234` + 10 digits → kept.
   - Any other country, or a number that fits no rule → undefined (send no `ph`; other keys still go).
   - `hashPhone` hashes the normalized value. Tests: `0244123456` (Ghana) → `233244123456`; `244123456` → `233244123456`; `233244123456` kept; `+233 24 412 3456` kept; `08031234567` (Nigeria) → `2348031234567`; `8031234567` → `2348031234567`; `2348031234567` kept; Kenya → undefined; `12345` (Ghana) → undefined.
2. `resolveMetaConfig(orderId)` (export it; T06/T07 use it): returns `{ formId, pixelId, accessToken, testEventCode, country, currency, productId } | null`. Lookup order (D2): the form of the order's latest FormSubmission; else the order's `webhookConfig.trackingForm`; else null. A form with no pixel ID or no decryptable CAPI token counts as no config (null). Tests for each branch, including a webhook order whose config has no tracking form (null) and a form with no token (null).
3. `fireCapiPurchaseEvent` uses `resolveMetaConfig` + the normalizer (behavior otherwise the same, still keyed on capiEventFired). `fireCapiInitiateCheckoutEvent` uses the normalizer with its form's country. Update `capiEventParity.test.ts` and `metaCapiService.test.ts` fixtures for the new hashes.
4. Graph API version: `GRAPH_API_VERSION = 'v18.0'` here, while the M8 insights client uses a newer one. Make CAPI use the same constant as `metaInsightsService` (find where it is defined; import it, do not copy the string). Report both values.
5. Export a payload builder for T06/T07 to reuse: `buildUserData({ customer, fbp, fbc, clientIp, clientUserAgent, country, externalId })` (the existing user_data logic, plus `external_id` = hashed customer id). Purchase uses it too.

Done when: all listed tests pass; no behavior change for Purchase other than the phone hash and the config lookup.

---

## Lane D: COD-200 task T05 (webhook "Tracking from checkout form")
Worktree `.claude/worktrees/m8b-d`, branch `m8b/lane-d`, DB `ecommerce_cod_test_d`.

1. API: `webhookService.createWebhook` / `updateWebhook` accept `trackingFormId` (number or null). Add it to the validator for the webhook routes. Before saving, check the form exists in the CURRENT tenant (`prisma.checkoutForm.findFirst({ where: { id } })` under the tenant scope); otherwise 400 "Checkout form not found". `getAllWebhooks` / `getWebhookById` return `trackingForm: { id, name, facebookPixelId }` (pixel id read from `pixelConfig`; never return the CAPI token). Tests: another tenant's form is rejected; null clears it; the read returns the pixel id and no token.
2. UI: the webhook config edit screen (find it under `frontend/src/pages` / `components` for webhooks). Add a select "Tracking from checkout form": first option "None"; then the tenant's checkout forms, with forms for the webhook's product first (then the rest, each group by name). Under it, read-only: "Meta pixel: <id>" or "This form has no Meta pixel set." One help line: "Webhook orders use this form's Meta pixel and token to send Confirmed and Delivered events." Match the existing form controls and styling on that screen (light and dark). No new screen.
3. Vitest: None is the default; product forms come first; pixel line shows the chosen form's id; saving sends `trackingFormId`.

Done when: tests pass; tsc and lint clean on both sides.

---

## Notes from T01 (add to common rules)
- If `npm ci` fails with a network error, copy `node_modules` from the main checkout with `cp -cR` (copy-on-write). Lockfiles are the same. Never change the main checkout.
- Run `npx prisma generate` in your worktree before any test: the T01 models exist only in the new client.
- Lanes B and D both edit `backend/src/services/webhookService.ts` and `webhookService.test.ts`. B edits only `processOrdersFromWebhook` and `KNOWN_FIELDS`. D edits only `createWebhook` / `updateWebhook` / `getAllWebhooks` / `getWebhookById`. Put new tests in a new `describe` block at the end of the test file. Do not reformat or move other code.
