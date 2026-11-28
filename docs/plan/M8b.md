# M8b: Meta ad attribution (owner-approved 2026-11-20)

- **Goal:** Meta gets OrderConfirmed and OrderDelivered events for each order, from all order sources. The Marketing page shows spend, orders and delivered orders per ad.
- **Design:** `docs/designs/meta-ad-attribution.md` (eng review done 2026-11-20, decisions D1–D10).
- **Done when:** the Success Criteria in the design hold (fbc coverage, ad-ID coverage, Delivered within 5% of CodAdmin, match quality 6.0+, per-ad spend within 1%).
- **Depends on:** M8 (merged, PR #345).
- **PR:** one PR. Branch `feature/m8b-meta-attribution` from `develop`, PR into `develop`. Never push to `main`.
- **Owner of every task:** builder, with Opus review, except T00 (owner).
- **Size key:** XS = 2 h, S = 3 to 4 h, M = 5 to 6 h, L = 7 to 8 h.
- **Working rules:** `codadmin/CLAUDE.md` applies. `npx prisma generate` before `tsc`. Apply each migration by hand to `ecommerce_cod_test`. Jest with `--runInBand --forceExit`. Each task's tests are in its done criteria.
- **Scope change (owner, 2026-11-28):** T00 is optional (owner may add hidden fields to own WordPress/quiz forms; not a blocker). T03 cancelled: no backfill of any kind, new orders only. T00 cancelled (owner, 2026-11-28). Webhook tracking (T02 intake, T05 dropdown) stays: it serves any user who imports orders by webhook. T14 runs after the deploy. T12 dropped (owner, 2026-11-28): the data-sharing sentence goes in the owner's own terms and conditions, not on the CodAdmin form. Effort now about 51 h.
- **Effort (original):** about 53 h (the design's first 35–40 h left out the backfill, Meta setup, milestone checks and parity week).

## Tasks

| ID | Task | Effort (h) | Depends on | Done criteria (testable) |
|---|---|---|---|---|
| M8b-T00 (COD-195) | Owner: hidden fields (fbclid/fbc, fbp, utm_*) on the quiz form and the main PDP form; one test order from a real ad click | – | Open Question 1 | Prod `webhook_data` shows fbc for the test order |
| M8b-T01 (COD-196) | Schema: Order attribution columns + `webhookConfigId`; `WebhookConfig.trackingFormId`; `MetaCapiEvent`; `MetaAdSpendDay`; custom conversion IDs on `MetaAdAccount`. Indexes `MetaCapiEvent(status, eventTime)`, `Order(tenantId, metaAdId)`, unique `MetaAdSpendDay(adAccountId, adId, date)`. New models in `TENANT_SCOPED_MODELS` | 4 | – | `migrate deploy` equals `schema.prisma`; applied to the test DB; non-null `tenantId` on new models |
| M8b-T02 (COD-197) | Capture at intake: checkout form and webhook intake read fbc, fbp, fbclid, utm_*, IP, user agent, source URL after the field mapping; save `webhookConfigId` and match quality (includes COD-194) | 4 | T01 | webhookService test: keys read after mapping, link saved |
| M8b-T03 (COD-198) | Launch backfill of attribution columns from saved `webhookData`; no events, no `webhookConfigId` (D8) | 2 | T02 | Dry run gives counts; second run changes no row |
| M8b-T04 (COD-199) | One phone normalizer (233/234 from the form country) and `resolveMetaConfig(order)`; Purchase and InitiateCheckout use them | 3 | T01 | 0244… → 233244…; number with code kept; unknown country sends no ph; `capiEventParity.test.ts` fixtures updated |
| M8b-T05 (COD-200) | Webhook "Tracking from checkout form": API with tenant check, UI dropdown (None, product forms first, pixel read-only) | 4 | T01 | API rejects another tenant's form; Vitest for dropdown order |
| M8b-T06 (COD-201) | Event row in `transitionOrder` via `createMany` + `skipDuplicates`; Delivered time = latest of deliveryDate, confirmed time, createdAt (today = status change time); prepaid create-in-confirmed writes OrderConfirmed; guard test on status writes | 5 | T01, T04 | Re-delivered order: no error, 1 row; old import: `skipped_too_old` |
| M8b-T07 (COD-202) | Sender queue `metaCapiEventQueue.ts`: `forEachTenant`, batches up to 1000, per-row `action_source`, skips (too old, no config, deleted final), 5 tries then failed, Meta 190 = "token invalid" with one warning per tenant per run | 7 | T06 | Order with no user agent does not fail its batch; token never logged (log spy) |
| M8b-T08 (COD-203) | Meta setup: draft calls for 2 custom conversions (owner confirms before any Meta change); store IDs; test events via `sendTestEvent`; check match quality | 2 | T07 | Both events in Events Manager with test code; EMQ 6.0+ |
| M8b-T09 (COD-204) | Ad-level pull: `level=ad`, `effective_status` incl. ARCHIVED and DELETED, custom conversion actions, 3-day re-pull, upsert | 5 | T01, T08 | Ad rows sum to campaign rows; deleted ad keeps its spend |
| M8b-T10 (COD-205) | Campaign rows service in `marketingFunnelService`: ad set and ad rows under each campaign; Orders and Delivered by `metaAdId`; Unattributed row; Status from real orders (cost per delivered vs profit per delivered order, open orders counted at the row's yield, product yield under 30 finished orders) | 5 | T02, T09 | Rows sum up; unit test per Status branch; low-Meta-CPA junk ad shows Over max CPA |
| M8b-T11 (COD-206) | Extend the Campaigns card: drill-down campaign > ad set > ad, Status on every row, Orders/Delivered/Cost per delivered columns, Unattributed row (mockup `docs/mockups/v2/marketing-ads.html`) | 5 | T10 | Light and dark at 1440 px and 760 px; no dead buttons; keyboard drill-down |
| M8b-T12 (COD-207) | Consent line under the order button on CodAdmin checkout forms (owner approves wording, Open Question 5) | 2 | – | Line shows on every checkout form |
| M8b-T13 (COD-208) | /simplify, /cso and /qa once on the milestone diff; apply fixes | 3 | T01–T12 | Fixes committed; CI green |
| M8b-T14 (COD-209) | Parity week after launch: Events Manager vs CodAdmin, per-ad spend vs Ads Manager | 3 | launch + 7 days | Table in the PR; Delivered within 5%, spend within 1% |

## Order of work

```
T01 schema ─┬─> T02 capture ─> T03 backfill
            ├─> T04 phone+config ─> T06 event row ─> T07 sender ─> T08 Meta setup ─> T09 ad pull ─> T10 ─> T11
            └─> T05 webhook dropdown                 (T12 consent any time)
```

- First shippable slice: T01, T02, T04, T06, T07 (OrderDelivered reaches Meta).
- Schema only in T01. After T01, up to 3 builders run T02, T04, T05 in parallel.
- T00 no longer blocks (2026-11-28). T08 needs the owner's OK before it changes Meta.
