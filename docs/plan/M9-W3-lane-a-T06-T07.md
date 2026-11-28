# M9 wave 3, lane A: security fixes from T04/T05, then COD-77 T06 and COD-78 T07

Worktree: `.claude/worktrees/m9-a`. Branch `m9/lane-a`. First run `git merge feature/m9-inbox-and-messages`, then `npx prisma generate` and `npx prisma migrate deploy` on `ecommerce_cod_test_a`. You are the only lane that may change the schema (a migration only if a task truly needs it; say so in the report).

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T06, T07, T15) first. Then read `src/services/messaging/` in full, `src/controllers/smsController.ts`, `src/controllers/whatsappController.ts` (the inbound part and the M7 auto-confirm YES/NO handling), `src/services/autoConfirm*` (find with grep), and the models `MessageLog`, `Conversation`, `OptOutEvent`, `Customer` (its opt-out fields).

Lane B is building `src/services/inbox/inboxService.ts` (`notify(...)`) at the same time and it is not merged yet. For "notify the right person" below, add ONE function `notifyCustomerReply({ tenantId, conversationId, recipientId | 'owner', preview })` in `src/services/messaging/replyNotify.ts` that calls the existing notification helper today, with the comment `// M9: switch to inboxService.notify (event customer_reply) after lane B merges`. Do not touch `notificationService.ts`.

## Part 1: security fixes (own commit, first)
1. **Arkesel callback auth, fail closed.** Check Arkesel's SMS v2 send API (the one the adapter calls) for a per-message callback / delivery-report URL parameter. Look at the request body the adapter sends and Arkesel's docs (if the docs do not render, say so).
   - If a per-message URL exists: send `<API base>/api/sms/webhook?token=<ARKESEL_CALLBACK_TOKEN>` with every send when the token is set. Then in production (`NODE_ENV=production`) the webhook returns 401 when the token env is not set; in dev and test it accepts with the one warning.
   - If no per-message URL exists: keep accepting without a token when the env is not set (the dashboard URL in prod has no token yet), but log the warning on every 100th call, not once, and add a line to the report that the owner must set the env and the dashboard URL before it can fail closed.
   - Either way, add the env var to `.env.example` and the deploy env list the repo uses (grep for `META_ADS_CONFIG_ID` to find the places).
2. **Retry gate.** `retry`: refuse with 409 when a row with `retryOfId = id` already exists in status pending, sent, delivered or read. Max 3 retries per original message (count the chain). Do the check and the insert in one transaction, or lock the original row (`SELECT ... FOR UPDATE`) so two clicks at once make one row (test with two parallel calls).
3. **Resend-as-SMS gate.** Allowed only when the original is `failed`, or is `sent` and not delivered after 10 minutes, or is `skipped`. Refuse with 409 when a row with `fallbackOfId = id` already exists that is not failed. Same transaction or lock as above.
4. **Backfill `provider` on old rows.** Callbacks now match on `provider`, so rows sent before this deploy would lose their status updates. Add a small data migration: `UPDATE message_logs SET provider = 'arkesel' WHERE provider IS NULL AND channel = 'sms'`, `'whatsapp_cloud'` for `whatsapp`. Leave email NULL (no email statuses). Use the real table and column names from `schema.prisma`. Row count unchanged.

Commit: `fix(M9): fail-closed Arkesel callbacks, retry and resend gates, provider backfill (COD-77)`.

## Part 2: T06 inbound WhatsApp (full)
1. Move inbound handling from `whatsappController.ts` into `src/services/messaging/inbound.ts`, using the adapter's `parseInbound`. The signature check stays first (bad signature: 401, nothing written).
2. For each inbound message:
   - Find or create the `Conversation` on `(tenantId, channel=whatsapp, phone)` (phone in the same E.164 form as `Customer.phone`). Link `customerId` when a customer with that phone exists; an unknown number opens a conversation with `customerId = null`.
   - Write an inbound `MessageLog` row (direction inbound, `conversationId`, `provider = 'whatsapp_cloud'`, the provider message id). A repeat webhook for the same provider message id writes nothing new (idempotent).
   - Link `inReplyToId` to the outbound message it answers: the WhatsApp `context.id` when present, else the latest outbound message to that phone in the last 7 days. Set that outbound row to `replied` and `repliedAt` (this is the only place that sets `replied`).
   - Update `lastMessageAt`, `lastInboundAt` (24 h window). Set `status = open`.
3. **YES / NO** (approved scope): the reply still goes to the M7 auto-confirm handlers exactly as today, and it is also stored in the thread as above. It does NOT create a notification and does NOT set `unanswered`.
4. **Other text:** sets `unanswered = true` and calls `notifyCustomerReply`. The recipient is the conversation's `assignedToId`; else the rep assigned to the customer's latest open order; else the owner.
5. **Opt-out words:** `STOP`, `UNSUBSCRIBE`, `STOP ALL` (case-insensitive, trimmed, the whole message). Set the customer's WhatsApp opt-out, write an `OptOutEvent` (`reason = stop_reply`, `channel = whatsapp`, phone, customerId if any). Send no reply. `START` re-subscribes (`reason = resubscribe`). Store the message in the thread; no notification.

Commit: `feat(M9): inbound WhatsApp conversations, reply links and opt-out words (COD-77 T06)`.

## Part 3: T07 conversations API
1. `GET /api/conversations` with filters `status` (open | done), `unanswered`, `assignedTo` (me | userId | none), `channel`, `q` (name or phone), cursor paging by `lastMessageAt` desc. Each row: customer name or phone, last message preview, unread/unanswered flag, assigned user, 24 h window open or closed.
2. `GET /api/conversations/:id/messages`: inbound and outbound rows in time order, including outbound messages to that phone that were sent before the conversation existed (auto-confirm, workflow, manual), each with its status and `inReplyToId`.
3. `POST /api/conversations/:id/reply` `{ body }` or `{ templateId, variables }`:
   - Inside the 24 h window: free text through `messageSender.send` with `conversationId`. Sets `unanswered = false`.
   - Outside the window: free text is refused with 422 and the message "The 24 hour window is closed. Send an approved template." A template send is allowed (use the existing WhatsApp template send; T09 builds the template list later, so accept a Meta template name for now and say so in the report).
   - Opt-out never blocks a reply to a customer who wrote first (inbound in the last 24 h); otherwise an opted-out customer is refused with 409.
4. `PATCH /api/conversations/:id` `{ assignedToId?, status? }`. Assign and done persist; assigning notifies the new assignee through `notifyCustomerReply`'s sibling or the same helper (one place).
5. Access: owner, admin and manager see all conversations in the tenant. A rep sees conversations whose customer has an order assigned to them, or that are assigned to them. Tenant scoped; another tenant's conversation is 404.

Commit: `feat(M9): conversations API, reply, assign and done (COD-78 T07)`.

## Tests
- Unit: Arkesel token fail-closed rules; retry and resend gates incl. two parallel calls; inbound parse; reply link by context id and by latest outbound; YES/NO stored with no notification and not unanswered; STOP and START write `OptOutEvent`; window rule; rep visibility rule.
- Integration against `ecommerce_cod_test_a`: inbound webhook creates a conversation and a log row; repeat webhook is idempotent; unknown number; bad signature 401; YES still confirms the order through M7 and appears in the thread; reply inside and outside the window; rep cannot see another rep's conversation; two tenants 404; provider backfill leaves row count equal.
- Existing auto-confirm, inbound WhatsApp, SMS and message status tests still pass: find with `grep -rl` and run by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log saved. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Three commits as named above. Do not push. Reply with: commit shas, files changed, check output, the Arkesel per-message URL answer (with the doc URL or "docs did not render"), anything you changed from this spec and why.
