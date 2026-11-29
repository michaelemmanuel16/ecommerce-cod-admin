# M9 wave 1, lane A: COD-77 tasks T01, T02, T03 (schema)

Worktree: `.claude/worktrees/m9-a`. Branch `m9/lane-a` (from `feature/m9-inbox-and-messages`). Test DB `ecommerce_cod_test_a` (docker container `ecommerce-postgres-dev`, user `ecommerce_user`, password in `backend/.env.test`). You are the only lane that changes the schema.

Read the repo `CLAUDE.md`, `docs/plan/M9.md` (section "Approved scope" first, then rows T01, T02, T03) before you start.

## Setup
1. `cd backend && npm ci` if `node_modules` is missing. Do not download anything else.
2. Bring `ecommerce_cod_test_a` up to the current migrations with `npx prisma migrate deploy` (DATABASE_URL pointing at `ecommerce_cod_test_a`).

## Conventions (same as M5 to M8)
Every NEW model: required `tenantId` + `Tenant` relation (`onDelete: Cascade, onUpdate: NoAction`), `@@index([tenantId])`, snake_case `@map` / `@@map`, back-relation on `Tenant`, and the model name added to `TENANT_SCOPED_MODELS` in `src/utils/prismaExtensions.ts`. Relations to `User` that already exist on a model need relation names. Do not change existing columns except where this spec says so.

## One migration `m9_inbox_and_messages`

### T01 messaging
1. `enum MessageStatus`: add `replied`.
2. `MessageLog`: add `provider String?` (arkesel | whatsapp_cloud | resend | smtp), `repliedAt DateTime?`, `conversationId Int?` (FK `Conversation`, SetNull, indexed), `inReplyToId Int?` (self relation "MessageReply", SetNull: the outbound message an inbound reply answers), `fallbackOfId Int?` (self relation "MessageFallback", SetNull), `retryOfId Int?` (self relation "MessageRetry", SetNull). Existing rows keep working (row count equal before and after).
3. `MessageEvent`: `id`, `tenantId`, `messageLogId` (FK Cascade), `status MessageStatus`, `providerStatus String?`, `failureReason String?`, `payload Json?`, `occurredAt DateTime`, `createdAt`. `@@unique([messageLogId, status])` (callbacks upsert), `@@index([tenantId, occurredAt])`.
4. `PendingMessageEvent` (holding table for status events that arrive before the send call returns). The Arkesel and WhatsApp callbacks may carry no tenant, so this is a SYSTEM model: no `tenantId`, NOT in the scoped list. Add a comment that says why. Fields: `id`, `provider String`, `providerMessageId String`, `status MessageStatus`, `payload Json?`, `receivedAt DateTime @default(now())`, `expiresAt DateTime`. `@@index([providerMessageId])`, `@@index([expiresAt])`. Add a unit test that asserts it is NOT in the scoped list, so the exception is deliberate.
5. `enum ConversationStatus { open done }`. `Conversation`: `id`, `tenantId`, `channel MessageChannel`, `phone String` (E.164 as stored on `Customer`), `customerId Int?` (FK Customer, SetNull), `assignedToId Int?` (FK User, SetNull), `status ConversationStatus @default(open)`, `unanswered Boolean @default(false)`, `lastMessageAt DateTime`, `lastInboundAt DateTime?` (24 hour WhatsApp window), `createdAt`, `updatedAt`. `@@unique([tenantId, channel, phone])`, `@@index([tenantId, status, lastMessageAt])`, `@@index([assignedToId])`.
6. `MessageTemplate` (one list for all channels; the old `SmsTemplate` and `EmailTemplate` stay for now, T09 migrates the rows): `id`, `tenantId`, `channel MessageChannel`, `name String`, `purpose String?` (for example `auto_confirm`), `subject String?` (email), `body String`, `variables String[] @default([])`, `language String?`, `category String?`, `quickReplies Json?`, `metaTemplateName String?`, `metaStatus String?` (APPROVED | PENDING | REJECTED | PAUSED), `metaRejectReason String?`, `legacySource String?` (sms_templates | email_templates | notification_templates), `legacyId Int?`, `createdAt`, `updatedAt`. `@@unique([tenantId, channel, name])`.
7. `enum OptOutReason { stop_reply unsubscribe_link staff import resubscribe }`. `OptOutEvent`: `id`, `tenantId`, `customerId Int?` (SetNull), `phone String?`, `email String?`, `channel MessageChannel`, `optedOut Boolean`, `reason OptOutReason`, `actorId Int?` (User, SetNull), `note String?`, `createdAt`. `@@index([tenantId, phone])`, `@@index([customerId])`.
8. Do NOT add `Campaign` or `ScheduledMessage` (parked by the owner).

### T02 inbox
1. `enum NotificationKind { alert reply mention reminder note system }`.
2. `Notification` (exists, required `tenantId` already): add `kind NotificationKind @default(alert)`, `subjectType String?` (order | customer | payout | product | conversation | workflow | connection), `subjectId Int?`, `actorId Int?` (User, SetNull, relation name "NotificationActor"; give the existing user relation a name too), `readAt DateTime?`, `snoozedUntil DateTime?`, `doneAt DateTime?`. Backfill in the migration SQL: `read_at = created_at` where `is_read`; `kind = 'system'` for rows whose `type` is a system or job alert type you find in the code (list the mapping you used in the report; anything unknown stays `alert`). Add `@@index([tenantId, userId, doneAt, createdAt])`.
3. `enum ReminderStatus { pending sent cancelled }`. `Reminder`: `id`, `tenantId`, `createdById` (User), `assignedToId` (User), `subjectType String?`, `subjectId Int?`, `note String @db.VarChar(1000)`, `dueAt DateTime`, `status ReminderStatus @default(pending)`, `sentAt DateTime?`, `createdAt`, `updatedAt`. `@@index([status, dueAt])`, `@@index([assignedToId, status])`.
4. `Thread`: `id`, `tenantId`, `subjectType String`, `subjectId Int`, `archivedAt DateTime?`, `createdAt`. `@@unique([tenantId, subjectType, subjectId])`.
5. `Comment`: `id`, `tenantId`, `threadId` (Cascade), `authorId` (User), `parentId Int?` (self, SetNull), `body String @db.VarChar(4000)`, `mentionIds Int[] @default([])`, `editedAt DateTime?`, `deletedAt DateTime?`, `createdAt`. `@@index([threadId, createdAt])`.
6. `ThreadRead`: `id`, `tenantId`, `threadId` (Cascade), `userId` (User, Cascade), `lastReadAt DateTime`. `@@unique([threadId, userId])`.
7. `NotificationPreference`: `id`, `tenantId`, `userId` (Cascade), `event String`, `inApp Boolean @default(true)`, `email Boolean @default(false)`, `sms Boolean @default(false)`, `whatsapp Boolean @default(false)`, `updatedAt`. `@@unique([userId, event])`.
8. `RoleNotificationDefault`: `id`, `tenantId`, `role UserRole`, `event String`, same four booleans, `updatedAt`. `@@unique([tenantId, role, event])`.

### T03 workflows and connections
1. `enum WorkflowRunMode { live test }`. `WorkflowExecution` (exists): add `mode WorkflowRunMode @default(live)`, `steps Json @default("[]")` (one entry per step: index, type, status, startedAt, finishedAt, result, error), `orderId Int?` (FK Order, SetNull, indexed), `idempotencyKey String?`, `triggerSource String?` (screen | agent | mcp | import | payment | schedule | webhook | manual | catch_up), `failedStepIndex Int?`, `resumeAt DateTime?` (set while a Wait is pending). `@@unique([tenantId, idempotencyKey])` (NULLs are distinct in Postgres, so old rows are fine). Old executions stay readable.
2. `Workflow` (exists; `triggerData` already exists, do not re-add): add `webhookTokenHash String? @unique` (T22 webhook trigger, sha256 hex) and `lastScheduledRunAt DateTime?` (T22 late catch-up).
3. `WorkflowTriggerOutbox` (trigger events kept when the queue is down): `id`, `tenantId`, `event String`, `payload Json`, `attempts Int @default(0)`, `lastError String?`, `createdAt`, `processedAt DateTime?`. `@@index([processedAt, createdAt])`.
4. `enum ConnectionEventLevel { info warning error }`. `ConnectionEvent`: `id`, `tenantId`, `connection String` (sms | whatsapp | email | paystack | meta | checkout | webhook | csv), `level ConnectionEventLevel`, `message String`, `details Json?`, `createdAt`. `@@index([tenantId, createdAt])`, `@@index([tenantId, connection, level])`.
5. `Order`: add `isTest Boolean @default(false) @map("is_test")`.
6. `PendingCheckout`: add `providerId Int? @map("provider_id")` (FK `PaymentConnection`, SetNull, indexed). Keep the existing `provider` string.
7. `WebhookLog`: add `retryOfId Int?` (self relation "WebhookLogRetry", SetNull) and `orderId Int?` (FK Order, SetNull) so a retry links to the failed row and to the order it made.

## Checks (all must pass; paste the output in your report)
- `npx prisma format`; write the migration (use `migrate dev --create-only` against a scratch DB or write the SQL by hand). Adding `replied` to `MessageStatus` uses `ALTER TYPE ... ADD VALUE`; make sure nothing in the same migration uses the new value.
- `npx prisma migrate deploy` on `ecommerce_cod_test_a`, and also on `ecommerce_cod_test` (the shared test DB), `ecommerce_cod_test_b` and `ecommerce_cod_test_c` (other lanes need it).
- `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <a scratch DB url> --exit-code` shows no drift.
- Row count of `message_logs` and `notifications` on `ecommerce_cod_test_a` equal before and after.
- `npx prisma generate && npx tsc --noEmit && npm run lint`.
- `npx jest --runInBand --forceExit src/__tests__/unit` (unit only; never the full suite). Use `timeout 900` and save the full log.
- A unit test that every new tenant model name is in the scoped list, and that `PendingMessageEvent` is not.

## Report
One commit: `feat(M9): inbox and messages schema (COD-77)`. Do not push. Reply with: commit sha, migration folder name, check output, the Notification kind backfill mapping, anything you changed from this spec and why.
