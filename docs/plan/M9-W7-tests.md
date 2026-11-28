# M9 wave 7: tests (T46, T47, T48)

Read `docs/plan/M9.md` rows T46–T48 first. They give the done-when lines.

## Rules for every lane

1. Merge `feature/m9-inbox-and-messages` into your lane branch first. Do not push.
2. Many M9 tests already exist (list below). **First audit, then fill gaps.** Do not rewrite or duplicate a test that already covers a case. Write a short gap table in your report: case → existing test file, or "new".
3. Tests only. Change app code only when a test finds a real bug. Then fix it in the smallest way, in its own commit, and name it in your report.
4. No schema changes. No mocks of Prisma in integration tests: use your lane's test DB (`ecommerce_cod_test_<lane>`). Run `npx prisma generate` before `./node_modules/.bin/tsc --noEmit`.
5. Run jest with `--runInBand --forceExit` inside `timeout 900`. Write the full log to a file and report the pass/fail lines.
6. Do not kill processes by pattern (`pkill -f`). Stop only the PIDs you started.
7. One commit per task: `test(M9): ... (COD-85 T4x)`.

Existing M9 backend tests (in `backend/src/__tests__/`):
integration: bulkSendOptOut, connectionsApi, conversationSecurity, conversationsApi, inboundConversations, inboundWebhooksT28, inboxFeedApi, inboxPreferencesApi, m9AutoConfirmRules, messageFiguresApi, messageStatusApi, messageTemplatesApi, messageTrackingApi, optOutsApi, reminders, repAgentInbox, settingsBackendsT27, threads, workflowAssignCatchUpT23, workflowConditionsGate, workflowListGalleryT25, workflowQueueDown, workflowRunHistoryT24, workflowTriggerPaths, workflowTriggersT22, workflowWaitRestart.
unit: arkeselCallbackToken, connectionCards, conversationRules, inboxFeedService, inboxService, m9ScopedModels, messageCleanup, messageSender, messageStats, messageStatus, messagingAdapters, optOutByPhone, optOutService, paystackKeyPrefix, reminderService, safeHttp, templateRules, threadService, workflowEngine, workflowEnqueue, workflowRegionAssign, workflowSchedule, workflowTriggers, workflowValidation.

## Lane A: T46 messaging

Cases that must be covered (by an existing or a new test):
- Status events: sent → delivered → read, out-of-order events do not move a status back, a duplicate provider event is counted once.
- Inbound reply: a WhatsApp reply makes or reopens the conversation, sets `replied`, and lands once.
- Opt-outs: STOP (and the local words the code accepts) opts the customer out on that channel; a send to an opted-out customer is skipped and recorded as `skipped`; opt back in works.
- Message totals contract: `/api/messages` figures (sent, delivered, read, failed, replied) equal a count of the rows in the fixture, for one date range, per channel.
- Two tenants: tenant B's messages, conversations, templates and opt-outs never show for tenant A on any messages endpoint.
- **No scheduled-send restart test.** T13 is parked.

## Lane B: T47 inbox and roles

- The done-when case: a customer reply and a team note each appear in the right person's inbox, **once each**.
- Reminders: a past date is refused; a due reminder fires once; a deactivated user's reminder goes to the fallback person.
- Threads and mentions: a mention notifies only a person who can see the subject; the mention list never includes someone who cannot.
- Preferences: a person's own setting beats the role default; the owner cannot turn off a locked in-app event; a channel that is not connected is not sent.
- Scoped inbox per role: a rep never sees another rep's rows (orders, conversations, threads, reminders). A manager sees their team only if that is the current rule. Check the code for the rule; do not invent one.
- Two tenants: tenant B's inbox items, reminders, threads, comments, thread reads and preferences never show for tenant A.

## Lane C: T48 workflow engine and two-tenant for all new models

- Engine: a wait step does not block the worker; a workflow paused in a wait resumes after a restart; a schedule trigger fires on time and once; region assign follows "Region is X" plus Assign to (even split).
- SSRF guard: the webhook action and any outbound URL refuse private, loopback and link-local hosts (check `safeHttp`).
- Static check (a test that reads the source): no file in the workflow action code calls `prisma.order.update` directly.
- Two-tenant for every new M9 model: MessageEvent, PendingMessageEvent, Conversation, MessageTemplate, OptOutEvent, Reminder, Thread, Comment, ThreadRead, NotificationPreference, RoleNotificationDefault, WorkflowTriggerOutbox, ConnectionEvent. For each model, one endpoint that reads it: tenant A cannot list it, get it by id, or change it for tenant B. Models with no endpoint: say so and test the service query instead. Lanes A and B cover the messaging and inbox endpoints; you cover the rest and write one table in your report that lists all 13 models and the test that covers each.

## Report

Result first. Then: gap table, new test files, any bug found and its fix commit, the jest pass/fail lines, and anything you could not cover.
