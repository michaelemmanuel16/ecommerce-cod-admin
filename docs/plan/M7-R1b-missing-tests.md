# M7 R1b — tests the R1 spec asked for (COD-193)

R1 code is in the working tree and reviewed. Do NOT change production code under `backend/src/services`,
`backend/src/controllers` or `frontend/src/pages|components` unless a new test proves a real bug — then make the
smallest fix and say so in the report. Read `docs/plan/M7-agy-rules.md` and `docs/plan/M7-R1-owner-fixes.md` first.
Do not commit, push, switch branches or run migrate. The test DBs already have the `cancel` enum value.

Integration test command (only the files you touch, on test DB b):
`cd backend && DATABASE_URL=<.env.test URL with db ecommerce_cod_test_b> npx jest --config jest.integration.config.js --runInBand --forceExit <files>`

## Tests to add (extend the existing files named; create a new file only if none fits)

1. `m7CommissionEntries.test.ts` — Rep pay setting:
   - store `features.rewards = { baseCommission: '5.00', upsellPercent: '12.50' }` on the tenant's systemConfig →
     confirm by rep creates base 5.0000 and upsell = 12.5% of extra value (round half up, 2 dp).
   - no setting → base 8 and 10%.
2. `m7T11RepApiPart2.test.ts` — `/api/rep/orders/:id/call-card` (or the route the call card uses) returns
   `pay.baseCommission` and `pay.upsellPercent` from the stored setting.
3. `m7CommissionEntries.test.ts` (or `m5CommissionPosting.test.ts`) — Return deduction:
   order confirmed by rep → delivered (entries earned, GL DR 5050 / CR 2020) → payout records them paid →
   order returned ⇒ exactly one deduction per (user, kind): status earned, amount −8 (and −upsell if any),
   note `Order #<id> returned`, journalEntryId set; GL has DR 2020 / CR 5050 for 8.
   Call `voidOpenEntriesForOrder` a second time (and also move the order to another non-delivered status) ⇒
   still one live deduction, the first one is NOT voided, and no extra journal entry is posted.
   Owed for the rep is −8; the rep then earns +8 on a new delivered order ⇒ owed 0; a payout then is rejected.
4. `m7UpsellService.test.ts` — Downgrade: replace the test "rejects a smaller package (400)" with:
   2 sets → 1 set lowers subtotal, totalAmount and codAmount by the price difference; the package order item becomes
   the smaller package; no active package UpsellLine; no upsell commission entry; an add-on chosen at the same time
   still makes an UpsellLine and counts as extra value. Keep the upgrade tests passing.
5. `inboundWhatsapp.test.ts` — Buttons on an open auto-confirm order (mock `whatsappService.sendText` only):
   - `type: 'button', button: { payload: 'CONFIRM', text: '✓ Confirm order' }` → confirmed + reply text
     `Thank you, <first name>. Your order #<id> is confirmed. We will send it out for delivery.`
   - payload `CHANGE` → saidNo, requiresManualCall, customerResponse 'change', reply text from the spec.
   - payload `CANCEL` → customerResponse 'cancel', reply text from the spec; order status is still pending_confirmation.
   - `type: 'button', button: { text: 'Change my order' }` with no payload → no status change.
   - a reply send that throws does not undo the order update.
6. New unit test `backend/src/__tests__/unit/whatsappSendTemplate.test.ts` (mock only the HTTP call):
   `sendTemplate` with headerParams + bodyParams + buttonPayloads builds components in order header, body,
   button index '0','1','2' with `{ type: 'payload', payload }`; a call with only bodyParams builds the same body
   component as before.
7. `autoConfirm.test.ts` — assert the exact params: headerParams `[<product name>]`; bodyParams
   `[<full name>, <package label>, '<id>', <formatWithSign total>]`; an order with 2 items gives
   `"<label> + 1 more item"`. SMS text starts with `<businessName>: ` when systemConfig.businessName is set.

## Report back (digest only)
Files changed, commands run with pass/fail counts, any production code change and why.
