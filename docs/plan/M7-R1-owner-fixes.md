# M7 owner review round 1 — build spec (COD-193)

Branch: `feature/m7-lead-conversion` (work directly on it; do NOT create a branch, do NOT commit, do NOT push).
Repo root: /Users/mac/Downloads/claude/ecommerce-cod-admin. Read AGENTS.md / CLAUDE.md first.

Rules:
- Money only through `backend/src/utils/money.ts` helpers (Money.parse, Money.sum, Money.formatWithSign, ...). No JS number math on money.
- Keep changes surgical. Match existing style. No new abstractions beyond what is listed.
- Every item below needs tests (unit or integration) that fail before the change and pass after.
- Unit tests: `cd backend && npx jest --config jest.unit.config.js --forceExit <files>`. Never plain `jest`.
- Integration tests: `cd backend && DATABASE_URL=postgresql://<see .env.test>/ecommerce_cod_test_b npx jest --config jest.integration.config.js --runInBand --forceExit <files>` — run ONLY the files you touch.
- Frontend tests: `cd frontend && npx vitest run <files>`.
- Do not edit installed packages, do not mock away the code under test to force a pass.
- Finish with: `cd backend && npx tsc --noEmit && npm run lint`, `cd frontend && npx tsc --noEmit && npm run lint`.

---

## 1. Rep pay setting drives commission (backend)

Today: `commissionService.ts` uses fixed `BASE_COMMISSION_AMOUNT` (GH₵8) and `UPSELL_COMMISSION_RATE` (10%).
The tenant setting is saved by `rewardService.ts` (`REP_PAY_DEFAULTS`, `repPayOf(stored: RewardFeatures)`; type in `tenantFeatures.ts` `RewardFeatures.baseCommission / upsellPercent`), but nothing reads it for commission.

Do:
1. Add one function (in commissionService.ts or rewardService.ts, whichever avoids an import cycle) `getRepPay(tx | prisma, tenantId): Promise<{ base: Money; upsellRate: Decimal }>` that loads the tenant's stored reward features the same way rewardService already does and runs `repPayOf`. `upsellRate = upsellPercent / 100`.
2. `createCommissionEntriesOnConfirm`: base amount = `base` from the setting; upsell = round-half-up 2dp of extra value × `upsellRate`. `upsellCommissionFor` takes the rate as a parameter.
3. `commissionBackfillService.ts` (around line 118): its fallback uses the tenant setting, not the constant.
4. `repService.ts`: every place that formats or returns the base commission or upsell % to the rep app (about line 482 text, lines ~1162-1163 `baseCommission` / `upsellPercent`, and any upsell preview "you earn GH₵X") uses the tenant setting.
5. Remove `BASE_COMMISSION_AMOUNT` / `UPSELL_COMMISSION_RATE` if nothing uses them any more (keep defaults only in `REP_PAY_DEFAULTS`).
6. Existing entries keep their amounts. A pending upsell entry that is recomputed uses the current setting (same as today's recompute path).

Tests: setting base 5.00 and upsell 12.50% → confirm creates base 5.0000 and upsell = 12.5% of extra; no setting → 8 and 10%. Rep app settings endpoint returns the tenant values.

## 2. Return deducts PAID commission (backend + history display)

Today: `voidOpenEntriesForOrder` (commissionService.ts ~line 174) voids `pending`/`earned` entries and reverses own GL postings. `paid` entries are left alone, so the rep keeps money for a returned order.

Do, inside the same function (same transaction, after the open entries are voided):
1. Lock (`FOR UPDATE`) the order's `paid` entries with `amount > 0`.
2. For each paid entry, unless a deduction already exists (an entry with same `orderId`, same `userId`, same `kind`, `amount < 0`, `status <> 'void'`), create a deduction entry:
   `{ tenantId, orderId, userId, kind: <same kind>, status: 'earned', amount: -<paid amount>, earnedAt: now, note: 'Order #<orderId> returned' }`.
   Sum several paid rows of the same (userId, kind) into one deduction (a partial payout can split one entry into two rows).
3. GL: only when the paid entry's `journalEntryId` is the service's own `commission_accrual` posting (same test as the void path), post DR 2020 Commissions payable / CR 5050 Sales rep commission for the deduction amount, and store that journal entry id on the deduction row. Reuse `GLAutomationService.reverseCommissionAccrual` if it fits (pass the positive amount), otherwise add a sibling method next to it. Backfilled entries (journalEntryId = delivery JE) and never-posted entries get no GL post (the delivery reversal already covers them).
4. Idempotent: a second return/void call creates nothing new.
5. If the order goes back to delivered later, do nothing extra (no automatic re-credit) — out of scope.

Payout must handle negative earned entries (`payoutService.ts`):
- `summarize` already sums signed amounts, so owed = earned − deductions. Keep it.
- `allocateOldestFirst`: apply ALL negative entries first in full (pay = amount, remainder 0; they increase what is left to allocate), then positive entries oldest first. Never split a negative entry. Add unit tests: [+8, +5, −5] pay 8 → all three paid; [+8, −5] pay 3 → both paid; [−5] alone → owed −5, record throws 'Nothing is owed'.
- `countRepsOwed` / `listOwed` already filter owed > 0; keep.

History display:
- Wherever the rep app and the admin Rep commissions / payout detail list commission entries per order (find them: grep `commissionEntry` in repService.ts and the frontend pages under `frontend/src/pages/rep/` and finance/staff commission tabs), a row with amount < 0 shows the label `Order #<id> returned` and the amount as `−GH₵5` (use the existing currency formatter with sign; the minus sign is U+2212 if the existing formatter uses it, otherwise a plain '-' is fine — match `Money.formatWithSign`).
- Per-order sums in repService (~line 499-500: `baseAmt` / `upsellAmt`) must not net a deduction into the original order's line silently; the deduction shows as its own row. Totals (earned this month, owed) include it.

Tests (integration): order confirmed → delivered → earned → payout paid → returned ⇒ one deduction −8 earned; owed −8; next order earns +8 ⇒ owed 0; payout of 0 rejected; GL has DR 2020/CR 5050 for 8. Second return call ⇒ no second deduction.

## 3. Smaller package allowed (backend)

`upsellService.ts` ~line 401 throws `PACKAGE_DOWNGRADE` when the chosen package price is below the baseline. Owner: reps must be able to move a customer to a smaller package.

Do:
- Remove the throw. When `pkgPrice < baseline`: the order total goes down by (baseline − pkgPrice) through the same code path that applies a bigger package (items, totalAmount, codAmount all updated consistently). `packageExtraValue` for commission = 0 (no upsell reward). Add-ons chosen at the same time still count as extra value.
- Do not create an active UpsellLine with a negative or zero extraValue. If the service records a line for the package change, store extraValue 0 or skip the line — pick what keeps upsell leaderboards correct (a downgrade must not count as an upsell).
- Base commission is unchanged (still one base entry on confirm).
- Frontend rep app: if the package picker hides or disables smaller packages, show them. Show the new (lower) total before confirm, same as for bigger ones. No "upsell reward" text for a downgrade.

Tests: downgrade 2 sets → 1 set lowers total and cod amount; no upsell entry; leaderboard upsell count unchanged; upgrade still works.

## 4. Month name (frontend)

`frontend/src/pages/rep/RepNumbersPage.tsx` ~line 92 shows `data.period` ("2026-11"). Show "November 2026" (English month name + year). Use an existing date helper if the repo has one (grep `toLocaleDateString\|format(` in frontend/src/utils); else `new Date(Date.UTC(y, m-1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })`.

## 5. Rank text (frontend)

Same file, ~line 156 (call rep rank) and ~line 170 (upsell rank) show `${ordinal(rank)} of ${total}`.
- Upsell card: rep has 0 upsells this month → "No upsells yet".
- Either card: total === 1 → "Only call rep this month".
- Else "2nd of 5" (unchanged).
Check the data the page receives to know the rep's own upsell count (add it to the API response only if missing).

## 6. WhatsApp auto-confirm template with buttons (backend + frontend tag)

Template (to be submitted to Meta separately; code must send exactly this):
- name `order_auto_confirm`, language `en`, category UTILITY
- Header (text): `Your {{1}} Order` — {{1}} = product name of the first order item.
- Body:
  ```
  Hello {{1}},

  Thank you for your order.

  *Package:* {{2}}
  *Order number:* #{{3}}
  *Pay on delivery:* {{4}}

  Please confirm your order so we can send it out for delivery.
  ```
  {{1}} customer full name; {{2}} package label (the package name of the item if the order has one, e.g. "2 sets"; else "<qty> x <product name>"; if the order has more than one item append " + N more item(s)"); {{3}} order id; {{4}} total with currency symbol via the existing formatter (e.g. "GH₵360" — whatever `formatCurrency`/`Money.formatWithSign` gives for the tenant currency).
- Footer: `Tap a button below to reply.`
- Buttons (QUICK_REPLY, in order): `✓ Confirm order` payload `CONFIRM`, `Change my order` payload `CHANGE`, `Cancel order` payload `CANCEL`.

Code:
1. `whatsappService.sendTemplate`: extend options with optional `headerParams?: string[]` and `buttonPayloads?: string[]`. Build components: header (type 'header', text params) when given; body as today; one component per payload `{ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload }] }`. Existing callers unchanged. The message log body (`buildMessageBody`) should read like the real text if easy; otherwise template name + params is fine.
2. `autoConfirmService.ts`: WhatsApp channel sends the template (not `sendText`). On failure, fall back to SMS as today.
3. SMS text (fallback and SMS channel), plain GSM characters only, no ₵ sign:
   `<Store name>: Hello <first name>, please confirm order #<id>, <product name>, GHS <total> on delivery. Reply YES to confirm or NO to change or cancel.`
   `<Store name>` = the tenant/store display name already used elsewhere for customer messages (grep systemConfig / tenant name); if none, drop the "<Store name>: " prefix. Use the tenant currency code instead of GHS if it is not GHS.
4. Webhook (`whatsappController.ts` processInboundWhatsappMessage): for `message.type === 'button'` read `message.button.payload` FIRST; for interactive read `button_reply.id` first. Map: `CONFIRM` → yes, `CHANGE` → change, `CANCEL` → cancel. Typed text keeps today's matching (yes/y/confirm → yes; no/n/cancel → no).
5. Effects (only for an open auto-confirm, same guard as today):
   - yes → as today (confirmByCustomer, token used 'yes'). Then send free text: `Thank you, <first name>. Your order #<id> is confirmed. We will send it out for delivery.`
   - change → `saidNo: true, requiresManualCall: true, customerResponse: 'change'`, token used 'change' (or 'no' if the token response column cannot hold it). Reply: `Thank you, <first name>. One of our team will call you soon to make the change.`
   - cancel (button) → `saidNo: true, requiresManualCall: true, customerResponse: 'cancel'`. Reply: `Thank you, <first name>. One of our team will call you shortly about your order.`
   - typed no → as today (`customerResponse: 'no'`), no reply text needed (keep today).
   Replies use `whatsappService.sendText` (inside the 24h window). A reply failure is logged and must not undo the order update.
6. Schema: add `cancel` to `enum CustomerResponse` with a new Prisma migration (`ALTER TYPE "CustomerResponse" ADD VALUE 'cancel';`). Name it with the next timestamp in `backend/prisma/migrations`. Run `npx prisma generate`. Do NOT run migrate against any DB; Opus applies it.
7. Rep queue tag (`frontend/src/pages/rep/RepQueuePage.tsx` ~line 321, and the order/call card if it shows the same tag): by `customerResponse`:
   - 'change' → `Wants a change - call`
   - 'cancel' → `Wants to cancel - call once before cancel`
   - else (saidNo) → `Said NO - call once before cancel` (unchanged)
   Make sure the queue API returns `customerResponse` (repService.ts ~line 943 area).

Tests: webhook button payload CHANGE sets change + sends reply; CANCEL sets cancel; CONFIRM confirms; button text "Change my order" without payload does nothing harmful; typed YES still works. autoConfirm sends template `order_auto_confirm` with header/body/payload components and correct params (mock the HTTP call only). Queue tag test for the three labels.

---

## Report back (digest only)
- Files changed (list), migration name.
- Commands run and their pass/fail counts.
- Anything you could not do or decided differently, with the reason.
