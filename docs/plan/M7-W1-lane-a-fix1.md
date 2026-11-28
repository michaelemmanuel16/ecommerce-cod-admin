# M7 wave 1, lane A: fix round 1 (T05, T08, T09)

Worktree `.claude/worktrees/m7-a`, branch `m7/lane-a`, test DB `ecommerce_cod_test_a`. Read `docs/plan/M7-agy-rules.md` first. One new commit: `fix: lane A review fixes (COD-64, M7-T05/T08/T09)`. Do not amend or rebase the earlier commits.

## 1. One Operations settings route only
`/api/admin/settings/operations` and `/api/settings/operations` both exist. Keep the `/api/admin/settings/operations` routes in `adminRoutes.ts`. Delete `routes/settingsRoutes.ts` and its two lines in `server.ts`. Update any test that calls `/api/settings/operations`.

## 2. confirmByCustomer acts only on an order waiting for confirmation
In `orderService.confirmByCustomer`:
- If status is `pending_confirmation`: confirm as today.
- Any other status (confirmed by a rep, cancelled, shipped, delivered, ...): change nothing, log at info level with orderId and status, return the order. Remove the branch that writes `customerResponse='yes'` onto an already confirmed order. Reason: a rep-confirmed order would then count as "auto-confirmed" in time-to-first-call.
- Test: rep-confirmed order, then customer YES: `customerResponse` stays null, the KPI still counts the rep's call minutes.
- Test: shipped order, then YES: no error, no change.

## 3. Public confirm POST: actions `yes` and `change` only
- Accept only `yes` and `change` (spec). Anything else is 400. Remove `no` and `confirm`.
- `change`: set `customerResponse='change'` and `requiresManualCall=true`. Order stays `pending_confirmation` and stays in the queue. Mark the token used.
- `yes`: as today, through `confirmByCustomer` (now a no-op for non-pending orders, so the token is still marked used and the reply is 200).

## 4. Auto-confirm message text
- The text says "Reply ... NO to cancel". A NO does not cancel (decision P2: the order stays open and a rep calls). New text: `Hello {name}, thank you for your order #{id} of {currency} {total}. Reply YES to confirm it. Reply NO if you want to change or cancel, and our team will call you.`
- Remove the confirm link from the message. M7 builds no `/c/:token` page, so the link opens a missing page. Keep the token and the public API.
- Update the tests that check the text.

## 5. Inbound WhatsApp: store first, then act
In `processInboundWhatsappMessage`:
- Create the `MessageLog` row before any order change. `providerMessageId` is unique: on a unique error (Prisma P2002), log "duplicate" and return. Keep the `findFirst` pre-check or drop it, your choice; the insert is the real guard. This stops two parallel deliveries of the same message from both confirming the order.
- After the order step, update that row's `orderId` if an order was found.
- YES and NO act only on an open auto-confirm: status `pending_confirmation` and `autoConfirmSentAt` not null. Remove the `status === 'confirmed'` part of the YES condition. A YES or NO on any other order is stored only.
- Test: the same message delivered twice at once (`Promise.all` of two webhook calls) gives one MessageLog row and one status change.

## 6. Queue wait alert: run it, and include said-NO orders
- `checkQueueWaitAlerts` has no caller. Add a repeating job every 5 minutes next to the jobs in `queues/agingQueue.ts` (same Bull pattern as `setupAgingCron`), which runs `checkQueueWaitAlerts` for each active tenant inside `runInTenant`. One failing tenant must not stop the others (log and continue).
- Remove `customerResponse: null` from the waiting-order filter. Orders with NO or change still wait for a call (P2) and must alert.
- Test: a said-NO order waiting 31 open minutes alerts; the second run does not alert again.

## Checks
`npx prisma generate`, `npx tsc --noEmit`, lint, all unit tests, and the integration files you touched (autoConfirm, inboundWhatsapp, kpiTimeToFirstCall, plus any for the job), against `ecommerce_cod_test_a`, with `--forceExit`. End with the DIGEST block.
