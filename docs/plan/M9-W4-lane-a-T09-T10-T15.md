# M9 wave 4, lane A: security fixes from T07, then COD-78 T09, T10, T15

Worktree: `.claude/worktrees/m9-a`. Branch `m9/lane-a`. First run `git merge feature/m9-inbox-and-messages` (it has all three lanes merged), then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_a`. You are the only lane that may change the schema (a migration only if a task truly needs it; say so in the report).

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T09, T10, T15) first. Then read `src/services/messaging/` in full (your own code), `src/services/inbox/inboxEvents.ts`, the models `MessageTemplate`, `OptOutEvent`, `Customer` (opt-out fields, unsubscribe token), the existing SMS and email template code (find with `grep -rln "template" src/services src/controllers`), the settings payload field `notificationTemplates` (grep), and the existing unsubscribe route and page (grep `unsubscribe`).

## Part 1: security fixes (own commit, first)
1. **Conversation assignee.** `PATCH /api/conversations/:id` with `assignedToId`: the assignee must be active, in my tenant, and in a role that can read conversations (super_admin, admin, manager, sales_rep). Any other role: 400 "This person cannot see conversations". A sales_rep may assign only to themselves or set none (403 otherwise). Add a `conversation_assigned` event to `inboxEvents.ts` (kind `reply`, in-app on for all roles) and use it for the assign notice instead of `customer_reply`.
2. **Opt-out by phone.** The reply opt-out check uses `customerId` only, so a conversation with `customerId = null` skips it. Check opt-out by phone as well: the customer with that phone in the tenant, or the latest `OptOutEvent` for that phone and channel (a `stop_reply` with no later `resubscribe` = opted out). Put this in ONE function `isOptedOut(tenantId, channel, phone, customerId?)` in the T10 opt-out service and use it in `messageSender.send` for every non-reply send, so `whatsappService.sendTemplate` and SMS are covered too. The "customer wrote first in the last 24 h" exception stays (reply path only).

Commit: `fix(M9): conversation assignee roles and opt-out by phone (COD-78)`.

## Part 2: T09 templates
1. One templates service and API: `GET/POST/PUT/DELETE /api/message-templates`, channel `sms | whatsapp | email`. WhatsApp templates carry Meta `name`, `language`, `category`, `status` (approved, pending, rejected), `components`, quick replies.
2. `POST /api/message-templates/sync` pulls the tenant's WhatsApp templates from Meta (the existing WhatsApp token and WABA id; Graph version as the existing WhatsApp code uses). Upsert by (tenant, name, language). A sync failure returns Meta's error text (400 with the text).
3. A rejected or pending WhatsApp template cannot be picked for a send: `messageSender` and the conversation reply refuse it with 409.
4. Data migration (in code, idempotent, run once from a migration-safe script or the deploy step the repo uses for data moves; say which): old SMS and email templates move into `MessageTemplate`. Count before = count after (test). Name clash in the same tenant and channel adds a suffix ` (2)`, ` (3)`.
5. Move the `notificationTemplates` text from tenant settings into `MessageTemplate` rows (channel and a `key` so the code that used it finds it), then make the callers read from the templates service and remove `notificationTemplates` from the settings payload (R8). grep proves no reader of `notificationTemplates` is left in backend code.
6. The conversation reply (T07) accepts `templateId` only now; remove the raw Meta `templateName` path you added.

Commit: `feat(M9): templates service, Meta sync and template migration (COD-78 T09)`.

## Part 3: T10 opt-outs
1. `src/services/messaging/optOutService.ts`: `setOptOut({ tenantId, phone, customerId?, channel, optedOut, reason, actorId? })` writes the customer flag (when a customer has that phone) and ALWAYS an `OptOutEvent` with reason (`stop_reply`, `resubscribe`, `staff`, `unsubscribe_link`). Opt-out applies per phone (two customers with one phone both change). Inbound STOP/START from T06 call this service.
2. `GET /api/customers/:id/opt-outs` (flags per channel and the event history), `PUT /api/customers/:id/opt-outs` `{ channel, optedOut }` (staff with `customers:update`; reason `staff`, actor stored).
3. Public unsubscribe page: the existing token route. A valid token opts out email (and the channel named in the link, if the link has one) with reason `unsubscribe_link`. A token for a deleted customer, or an unknown token, shows the same "You are unsubscribed" page and leaks no name, phone or store data (test the response body).
4. A one-to-one reply to a customer who wrote first (inbound in the last 24 h) is never blocked (keep the T07 test).

Commit: `feat(M9): opt-out service, customer flags API and unsubscribe page (COD-78 T10)`.

## Part 4: T15 auto-confirm on the Messages side
1. The auto-confirm message text comes from a `MessageTemplate` row (channel whatsapp, key `auto_confirm`), managed through the templates API. Migrate the current text into it (Part 2 step 5 may already cover it; say so).
2. YES and NO reach the M7 handlers through `inbound.ts` (already true; keep). A free-text reply opens or updates the conversation and does not change the order.
3. One test file `src/__tests__/integration/m9AutoConfirmRules.test.ts` covers the four rules: P2 a NO reply does not cancel the order; P4 a night order gets its message at once (no quiet-hours delay); P6 a confirmation by YES gives no commission to anyone; P5 a rep can reply in the conversation. Reuse the M7 fixtures and helpers (grep `m7MilestoneRules`).

Commit: `feat(M9): auto-confirm template and Messages-side rules (COD-78 T15)`.

## Tests
- Unit: assignee role rule; isOptedOut by phone with null customer; template pick refused when not approved; name clash suffix; opt-out per phone writes events; unsubscribe body leaks nothing.
- Integration against `ecommerce_cod_test_a`: assign to an agent is 400, rep assigning another rep is 403; reply to an opted-out unknown number outside 24 h is 409; template CRUD and sync with a mocked Graph (error text passes through); migration count before and after; notificationTemplates gone from the settings response; opt-out API; unsubscribe page for a deleted customer; the four auto-confirm rules.
- Existing auto-confirm, inbound WhatsApp, SMS, email, settings and conversation tests still pass: find with `grep -rl` and run by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Four commits as named above. Do not push. Reply with: commit shas, files changed, check output, how the template data move runs on deploy, anything you changed from this spec and why.
