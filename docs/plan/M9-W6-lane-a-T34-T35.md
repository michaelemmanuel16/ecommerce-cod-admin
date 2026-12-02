# M9 wave 6, lane A: COD-83 T34 (Templates UI, delete old MessageTemplates) and T35 (Opt-outs UI, unsubscribe page, customer flags)

Read `M9-W5-common.md` first (same rules for wave 6). Your branch already has your wave 5 Messages page. Mockup `docs/mockups/v2/messages.html` (Templates, Opt-outs tabs). Backend: `/api/message-templates` (`templateService.ts`, Meta sync), `optOutService.ts`, `customerOptOutController.ts` (`/api/customers/:id/opt-outs`), `unsubscribeRoutes.ts`. Old: `components/settings/integrations/MessageTemplates.tsx`, `pages/Communications.tsx`.

## Commit 1: T34 Templates tab
1. Templates tab on `/messages`: one list for all channels (SMS, WhatsApp, email), filter by channel, search. Create, edit, delete with the API's validation messages. WhatsApp templates show their Meta status (approved, pending, rejected) and a "Sync from Meta" action.
2. Merge tags the API supports, shown as insert chips; a live preview with sample data.
3. Delete `MessageTemplates.tsx` and every import of it (`grep -rn MessageTemplates frontend/src` must show nothing). Delete `pages/Communications.tsx` and its now-unused services and components if nothing else uses them; `/communications` redirects to `/messages`. List what you deleted.
4. Any old workflow or settings code that still reads the old template tables (`/sms-templates`, `/email-templates`, workflow `templateId`): point it at the new templates API or say exactly what is left in the report. Do not drop tables.
5. Commit: `feat(M9): message templates tab, old templates removed (COD-83 T34)`.

## Commit 2: T35 Opt-outs
1. Opt-outs tab: list of opted-out customers per channel, search, add an opt-out by phone, remove one. Every toggle goes through the API (it writes events).
2. Customer page: opt-out flags per channel (SMS, WhatsApp, email) that staff with `customers:update` can change; read-only for others.
3. Unsubscribe page (the public page from `unsubscribeRoutes`): restyle so it looks like the store (store name and colours the API gives), plain words, works on a phone at 360 px.
4. Commit: `feat(M9): opt-outs tab, customer flags and unsubscribe page (COD-83 T35)`.

## Tests (besides the common list)
No `MessageTemplates` import (a test or a grep in the report); WhatsApp template status shows; toggle calls the opt-out API; read-only user cannot toggle on the customer page.

## Commit 3: wave 5 follow-ups (Opus review of T30, T31)
1. Rep access (P5, M9 "Done when": a rep can reply to any customer on WhatsApp from Conversations). Let a rep (call rep role) open `/messages` with the **Conversations tab only** (no Overview, Log, Bulk send, Campaigns, Templates, Opt-outs), showing the conversations the API already scopes to them, with Reply. Change the menu rule and the page tab rule, not the API scope. If the permission grid blocks a rep's reply on the API, report it; do not widen other resources. Test: rep sees only the Conversations tab and can reply; rep cannot open the other tabs by URL.
2. Manager stays read-only on messages (the default grid). No change.
3. Type errors: the frontend root `npx tsc --noEmit` checks nothing. Run `npx tsc -p tsconfig.app.json --noEmit`. Fix every error in a file this milestone changed (`git diff --name-only origin/develop...HEAD -- frontend`); today that is `stores/authStore.ts` (4), `stores/workflowStore.ts` (3), `types/index.ts` (1), `pages/Orders.tsx` (1). Compare with `origin/develop` first and report which were already there. Leave errors in files M9 did not touch.
4. Commit: `fix(M9): rep conversations access and type errors (COD-83)`.
