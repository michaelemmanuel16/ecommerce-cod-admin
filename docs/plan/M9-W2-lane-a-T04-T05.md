# M9 wave 2, lane A: COD-77 tasks T04, T05 (provider interface, message status events)

Worktree: `.claude/worktrees/m9-a`. Branch `m9/lane-a`. First run `git merge --ff-only feature/m9-inbox-and-messages` (or `git merge feature/m9-inbox-and-messages`) so you have the latest milestone branch, then `npx prisma generate`. Test DB `ecommerce_cod_test_a` (already has the M9 migration; run `npx prisma migrate deploy` to be sure). You are the only lane that may change the schema; avoid it unless a task truly needs a column, and then say so in the report.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` ("Approved scope", rows T04, T05) first. Then read in full: `src/services/smsService.ts`, `src/services/whatsappService.ts`, `src/services/emailService.ts`, `src/controllers/whatsappController.ts`, `src/routes/smsRoutes.ts`, `src/queues/emailCampaignQueue.ts`, `src/queues/messageCleanupQueue.ts`, and the M9 models in `prisma/schema.prisma` (`MessageLog`, `MessageEvent`, `PendingMessageEvent`).

## T04: one messaging provider interface
1. Add `src/services/messaging/` with a `MessagingProvider` interface: `channel`, `name`, `isEnabled(tenantId)`, `send(input) -> { providerMessageId?, accepted: boolean, error? }`, `parseStatusCallback(req)` and, where the channel has one, `parseInbound(req)`. Adapters: Arkesel SMS, WhatsApp Cloud API, email (Resend as the platform sender, tenant SMTP when the tenant set it). Move the provider calls out of the three services into the adapters; the services keep their public functions and call the adapters, so callers do not change.
2. One `messageSender.send({ tenantId, channel, to, body | template, orderId?, customerId?, conversationId?, inReplyToId?, fallbackOfId?, retryOfId? })` writes the `MessageLog` row (with `provider` set), calls the adapter and updates the row. A disabled or unconfigured provider writes a row with status `skipped` and `errorMessage = 'provider_disabled'` and never throws. Remove the duplicate `messageLog.create` / `update` code this makes unused (the list in `smsService`, `whatsappService`, `emailService`, `whatsappController`). `emailCampaignQueue.ts` belongs to the parked bulk send: leave it working as it is, do not refactor it.
3. SMS fallback for WhatsApp keeps working and the SMS row links to the WhatsApp row through `fallbackOfId`.
4. Email: from `no-reply@codadminpro.com` (env `RESEND_FROM_EMAIL`) with the store name as the display name, `reply_to` = the store owner's email. Tenant SMTP, when set, uses the tenant's own from address.
5. Arkesel: check in Arkesel's public API docs whether a sender-ID SMS can deliver customer replies to a webhook. Write the answer with the doc URL in your report. Do not build inbound SMS.

## T05: message status events
1. Status callbacks (Arkesel delivery report, WhatsApp status webhook, Resend webhook if the code has one; if not, skip email statuses and say so) go through the adapter's `parseStatusCallback` and then one `messageStatus.record(provider, providerMessageId, status, occurredAt, payload)`.
2. `record` finds the `MessageLog` by `providerMessageId`, upserts a `MessageEvent` on `(messageLogId, status)`, and moves `MessageLog.status` forward only (pending < sent < delivered < read; `failed` from any state before delivered; `replied` is set by inbound only, T06). It sets `sentAt` / `deliveredAt` / `readAt` once. Failure reasons from the provider are mapped to short readable text (keep a table in the adapter).
3. Early event: when no `MessageLog` matches yet, write a `PendingMessageEvent` with `expiresAt = now + 1 hour`. After `messageSender` stores a `providerMessageId`, it applies any pending events for it and deletes them. A job (add it to `messageCleanupQueue.ts`) drops expired pending events with one log line each.
4. A status for a message older than the retention (90 days) is ignored.
5. Routes: `POST /api/messages/:id/retry` (resend the same channel, new row with `retryOfId`) and `POST /api/messages/:id/resend-sms` (send the body as SMS, new row with `fallbackOfId`). Owner, manager and the order's rep only; tenant scoped; 404 for another tenant.
6. Log clean-up must not erase campaign counters: check `messageCleanupQueue.ts` and keep any counter it reads from the rows it deletes.

## Tests
- Unit: stub provider; disabled provider writes `skipped`; status moves forward only; early event matched later; expired dropped; failure mapping; email from / reply-to.
- Integration against `ecommerce_cod_test_a`: Arkesel and WhatsApp callback routes write events; retry and resend-sms routes; two-tenant 404.
- Existing tests for SMS, WhatsApp, email and auto-confirm still pass: find them with `grep -rl` and run them by name.
- Run only named files plus `src/__tests__/unit`: `npx jest --runInBand --forceExit ...` inside `timeout 900`, full log to a file. Never the full suite.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.

## Report
Two commits: `feat(M9): messaging provider interface and adapters (COD-77 T04)` and `feat(M9): message status events, retry and resend as SMS (COD-77 T05)`. Do not push. Reply with: commit shas, files changed, check output, the Arkesel inbound answer with its URL, and anything you changed from this spec and why.
