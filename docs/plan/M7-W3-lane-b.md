# M7 wave 3, lane B: COD-67 tasks T17, T18, T20 (call card, upsell, customer risk UI)

Lane B. Worktree `.claude/worktrees/m7-b`, branch `m7/lane-b` (holds waves 1 and 2 merged), test DB `ecommerce_cod_test_b`. No schema changes (if you think you need one, stop and report under `open:`). Read `docs/plan/M7-agy-rules.md` first. One commit per task, in this order.

Read before you start:
- `docs/plan/M7.md` rows T17, T18, T20 (the "Done criteria" column is the acceptance test).
- `docs/prd/areas/08-rep-screen.md` sections F-756, F-757, F-758, F-759, F-766.
- The mockup `docs/mockups/v2/rep.html` (Queue: call card, "How did the call go?", Confirmed panel with upsell). Build in the v2 tokens and existing components.
- The APIs that exist: the call card endpoint from T10 (`backend/src/routes/repRoutes.ts`), `POST /api/calls` (call outcome service T03, upsell service T04, one-save guard T10), the customer endpoints and `POST /api/customers/:id/cod-override` (T06, T07).

## Split with lane A (read carefully)
Lane A builds the rep shell, the router and the Queue page at the same time. Do NOT edit the router, the rep shell, or any file under `frontend/src/pages/rep/` except `RepCallPage.tsx`.
- Build the call card as one component `frontend/src/components/rep/CallCard.tsx` with props `{ orderId: number; onDone: (nextOrderId: number | null) => void }`. It must work inside a desktop right panel (no page chrome of its own).
- Build the phone full-screen page `frontend/src/pages/rep/RepCallPage.tsx`: reads `:orderId` from the route, renders `CallCard` with a back button, and on done goes to `/rep/call/<nextOrderId>` or back to `/rep/queue` when there is no next order.
- Opus wires the route `/rep/call/:orderId` and the Queue right panel to your component after both lanes merge. Do not add the route yourself.

### T17: call card, outcomes, decline reasons, reasons on orders
- Header, buttons, customer block, order block, previous orders, call history, re-delivery hint, refusal count and risk tag: as in F-756. Read the data from the call card endpoint only.
- Outcomes (F-757): Confirmed, Not reachable, Call back later, Declined, Wrong number. Save button text follows the outcome ("Save as confirmed", "Save, not reachable", "Save call back", "Save as declined", "Save, wrong number"). Disabled until the outcome and its needed time or reason are set.
- Call back later: chips In 30 min, In 1 hour, Today 16:00, Tomorrow 09:00, plus a time input. A time in the past is blocked in the form (the server also rejects it).
- Declined needs a reason chip (F-758: Price too high, Prank or ordered by mistake, Changed mind, Bought elsewhere, Other). "Other" asks for a short note.
- Save posts to `POST /api/calls`. A 409 "Already handled" shows that message and reloads the card. On success: toast, then `onDone(nextOrderId)`. After Confirmed the toast reads "You earn GH₵8 if delivered" or "GH₵8 plus GH₵X if delivered" (X from the server response).
- If the order is no longer pending (cancelled or confirmed meanwhile), the card shows the new status and disables the outcome buttons.
- Reasons on orders (F-306): show the decline reason and the failure reason on the existing order details view where the order has one. Read-only display; reuse the existing labels.
- Vitest tests: save button text per outcome, disabled until reason/time set, past call-back time blocked, disabled outcomes on a cancelled order, 409 message.

### T18: upsell panel with live reward box
- In the Confirmed outcome, an optional "Change the order" panel (F-759). Package tiers and add-ons come from the card endpoint (the order's checkout form packages), not from code.
- The live box shows "You earn GH₵X extra if this order is delivered (10% of GH₵Y)" or "No extra value added. You still earn GH₵8 if it is delivered." The preview may compute the value from the listed package prices for display only; the save sends only `orderChanges {packageId, addOnIds}` and the server value is what the toast shows. The client never sends a money value.
- A package that is gone is not offered; the remaining tiers show.
- Use the `Money` helper on the frontend if there is one; otherwise format with the existing currency formatter. No float math for the saved value.
- Vitest tests: live box text for no change, a bigger package, an add-on, both.

### T20: customer add and edit from the call card; risk badge and COD override
- From the call card the rep can add and edit the customer (address, phone, alternate phone) through the existing customer modal and endpoints (T07). No delete button for reps.
- Customer page (`frontend/src/pages/CustomerDetails.tsx` and the customer list where risk shows): a High risk badge at 2 refusals; a "COD off" banner at 3 refusals (from `codBlocked`); an override form for owner, admin and manager only: allow or block, note required, posts to `/api/customers/:id/cod-override`, then reloads (the count restarts at 0 on the server).
- Reps do not see the override form.
- Vitest tests: badge at 2, banner when blocked, override form hidden for a rep, note required.

## Checks
Backend (if you touched it): generate, tsc, lint, unit, and the touched integration files. Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run <your test files>`. End with the DIGEST block.
