# M7 wave 3, lane A: COD-66 tasks T14, T15, T16 (rep UI part 1)

Lane A. Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a` (holds waves 1 and 2 merged), test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. One commit per task, in this order. Frontend work; no schema change expected (if you need one, stop and report).

Read before you start:
- `docs/plan/M7.md` rows T14, T15, T16 (the "Done criteria" column is the acceptance test) and the "Decide at task time" table.
- `docs/prd/areas/08-rep-screen.md` sections F-750, F-751, F-752, F-753, F-754, F-765.
- The mockup `docs/mockups/v2/rep.html` (Today, Queue, shell). Build in the v2 tokens and existing components, the same way the other v2 pages in `frontend/src/pages` are built.
- The rep API from wave 2: `backend/src/routes/repRoutes.ts` and its controller/service. Use these endpoints. Do not compute queue tabs, timers or counts in the browser when the API returns them.
- The rep home and the `features.repApp` flag routing that T13 added (frontend router). Build inside that.

## Split with lane B (read carefully)
Lane B builds the call card at the same time, in `frontend/src/components/rep/CallCard.tsx` and the page `frontend/src/pages/rep/RepCallPage.tsx`. Do NOT create or edit those two files.
- You own the rep shell, the rep routes in the router, and the Queue page.
- Add the route `/rep/call/:orderId` to the rep routes, pointing to a small placeholder page `frontend/src/pages/rep/RepCallPlaceholder.tsx` that shows the order id and a back link. Opus replaces it with lane B's page after both lanes merge.
- On desktop the Queue page shows the selected order in a right panel. Render the panel through one component `frontend/src/pages/rep/QueueCallPanel.tsx` with props `{ orderId: number; onDone: (nextOrderId: number | null) => void }`. For now it shows the order id and an "Open call card" link to `/rep/call/:orderId`. Opus swaps its body for lane B's `CallCard` after merge. On a phone, tapping an order goes to `/rep/call/:orderId`.

### T14: rep shell and navigation
- Left rail on desktop, bottom tabs on phone. Five pages (Today, Queue, My orders, My numbers, Earnings) and an Inbox link with the unread count. Badge counts come from the shell summary endpoint.
- My orders, My numbers and Earnings pages are wave 4 (T19). For now their routes show a short "Coming in this release" empty state inside the shell. No dead links.
- Basic phone support (F-751): a phone number shows as typed. A number that does not normalise shows the tag "Check number". No tap-to-call link when the number is not valid.
- Works at 360, 390, 760 and 1440 px. Light and dark mode.
- Vitest tests for the shell nav (desktop rail vs phone tabs) and the "Check number" tag.

### T15: Today page and reward card
- Matches `rep.html` Today in v2 tokens: calls done, confirmed, upsell extra, time to first call, target progress.
- Reward card: tiers from Settings via the reward progress endpoint (the T11 `/api/rep/reward-progress`). No 80% tier. The two old mockup spots that showed fixed amounts get the labels from the tiers. When the target is reached, show "Paid after month close".
- "No target set" when the API says so. Empty states for a new rep (zeros and dashes, no errors).
- Vitest tests for the empty state and the "No target set" state.

### T16: Queue page
- Tabs: New, Call back, Said NO, Not reachable, with counts from the API.
- Wait timer: the value comes from the server. It turns amber at the first-call target minutes and red at the queue wait alert minutes (both from Operations settings, returned by the API). The timer ticks in the browser between refreshes, starting from the server value.
- Late call-back: a call-back that is due shows highlighted in the Call back tab.
- Said NO flag text: "Said NO - call once before cancel".
- New order button: opens the existing Orders create form with the rep set as owner (T07 made rep-created orders belong to the rep). Do not build a second order form.
- Refresh after a save: the queue reloads so an order that left the queue (reassigned, auto-confirmed, handled) is gone.
- No dead buttons.
- Vitest tests: timer colour at target and at alert, said NO flag, tab counts from the API.

## Checks
Backend (if you touched it): generate, tsc, lint, unit, and the touched integration files. Frontend: `npx tsc --noEmit`, `npm run lint`, `npx vitest run <your test files>`. End with the DIGEST block.
