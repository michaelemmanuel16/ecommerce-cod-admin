# M9 wave 8: T49 /simplify fixes

Four review agents (reuse, simplification, efficiency, altitude) read the M9 diff
(`origin/develop...feature/m9-inbox-and-messages`). This file is the deduped list
to apply. **No behaviour change.** Same API responses, same rows, same UI text,
same permissions. If an item turns out to change behaviour, skip it and say so.

## Rules for both lanes

1. Merge `feature/m9-inbox-and-messages` into your lane branch first. Do not push.
2. Touch only the files named, plus their direct callers and tests.
3. No schema changes. No new dependencies.
4. Each numbered item: check it first (the reviewers did not trace every path).
   If it is a false positive, skip it and write one line why.
5. Commits: group by area, `refactor(M9): ... (COD-86 T49)`.
6. Checks before you report (write full logs to files, report pass/fail lines):
   - Lane A: `cd backend && npx prisma generate && ./node_modules/.bin/tsc --noEmit && npm run lint`,
     then `timeout 900 npx jest --runInBand --forceExit src/__tests__/unit` and the M9
     integration files you touched (test DB `ecommerce_cod_test_a`).
   - Lane B: `cd frontend && npx tsc -p tsconfig.app.json --noEmit` (0 errors in files you
     touched; 228 pre-M9 errors elsewhere are known), `npm run lint`, `timeout 900 npx vitest run`.
7. Do not kill processes by pattern. Stop only the PIDs you started.

## Lane A: backend (worktree m9-a, branch m9/lane-a)

All paths under `backend/src/`.

Reuse
- A1. Move `conversationPhone` (`services/messaging/inbound.ts`) and `eventPhone` +
  `phoneForms` (`services/messaging/optOutService.ts`) into `utils/phone.ts` as one helper
  each. Both callers use them. The optOutService search prefix strip uses the same helper,
  only if the results stay the same for the existing tests.
- A2. One shared `DAY_MS` (put it in an existing utils time/date file if there is one;
  else `utils/time.ts`). Replace the M9 copies.
- A3. One shared zod `pageQuery` / `positiveInt` for the M9 routes that each define their own.
  Same limits and defaults as today, per route.

Simplification
- A4. `messaging/messageLogQuery.ts`: build `logWhere(actor, q)` once in `listLog`.
- A5. One `seesAll(actor)` helper next to `orderScope`/`customerScope` in `authUtils`.
  Use it in `conversationService.ts` (SEES_ALL) and `messageStats.ts:86`. Same role set.
- A6. `workflowRunService.ts:208-214`: build `steps` directly; drop the duplicate key only
  if no reader (backend or frontend `pages/workflows`) uses it. Else skip.
- A7. `workflowRunService.ts` `workflowHasRules`: reuse the emptiness check in the
  conditions code if one exists. Else skip.
- A8. `workflowAssignTo.ts`: one `ROLE_MAP` lookup instead of the two `sales_rep` ternaries.
- A9. `providers/arkeselSmsProvider.ts` + `whatsappCloudProvider.ts`: share the
  `isEnabled !== false` normaliser (one small function in `providerCrypto` or a shared file).
- A10. `inbox/inboxEvents.ts`: delete the `InboxEventName = string` alias; derive
  `INBOX_EVENT_NAMES` from the map if it is the same list.
- A11. Unused exports (simplification report list, backend part): drop the `export` keyword
  where the name is used in its own file; delete the code where it has no use at all
  (`isNoteSubjectType`, `phoneForms` after A1, `closeWhatsappOAuthStore`,
  `findCatchUpOrderIds`, `presentStep`). Grep tests too before deleting. Keep exports
  that tests import.

Efficiency (same results, fewer or parallel queries)
- A12. `conversationService.ts:112-117`: the per-row last-message `findFirst` runs once per
  row. Run them in parallel (`Promise.all`) if they are sequential. Do not change the where.
- A13. `inboxService.ts` notify fan-out: handle recipients with `Promise.all`.
- A14. `threadService.ts` `listMentionable` / `activeMentionIds` / `notifyComment`:
  read the subject once, resolve permissions once per distinct role, and batch the scope
  check (`id IN (...)`), via `subjectAccess.ts`. The result set must be the same; the
  T47 mention tests must still pass.
- A15. `arkeselSmsProvider.ts`: `send` reuses the config it already read; add the same
  per-tenant TTL cache the WhatsApp provider has, and clear it where the WhatsApp cache is
  cleared (on settings save). If WhatsApp has no clear-on-save, skip the cache part.
- A16. `workflowCatchUpService.ts:50-55`: `select` only the fields the conditions read,
  and `product: { select: { name: true } }`. Check `evaluateConditions` for every field it reads.
- A17. `workflowCatchUpService.ts` + `workflowRunService.ts` batch enqueue: `queue.addBulk`
  (or `Promise.all`) instead of one awaited `add` per job. Same job data and options.
- A18. `queues/workflowSchedule.ts`: at start-up setup, read `getRepeatableJobs()` once
  and reuse it for every workflow.
- A19. `inbox/inboxFeedService.ts:187-189, 238-239`: run `actorNameMap` in parallel with
  the other two lookups.
- A20. `inbox/inboxPreferences.ts` `savePreferences`: one read before, upserts in one
  `$transaction`, one read for the response.

## Lane B: frontend (worktree m9-b, branch m9/lane-b)

All paths under `frontend/src/`.

Reuse
- B1. `pages/messages/format.ts` `initials`: use the one in `utils/people.ts`.
- B2. Date formatters (`stamp`, and `when` in the ActivityTab and WebhooksTab files) and the
  CardsTab `ago` wrapper: use `utils/format`. Same output text; if the output differs, skip.
- B3. Channel label maps: one map `{...CHANNEL_LABEL, inApp: 'In-app'}`, and replace the
  inline channel ternaries. Same labels.
- B4. One `STATUS_TONE` in `pages/messages/format.ts`, used by LogTab and the order
  `MessagesBlock`. They disagree on `skipped`: use the LogTab tone.
- B5. Number formatting: use `formatNumber` where M9 code hand-formats counts.

Simplification
- B6. `pages/connections/EmailDialog.tsx`, `SmsDialog.tsx`, `PaystackDialog.tsx`: one
  small `useDialogForm` hook (saving, testing, error, testNote, reset on open).
- B7. `EmailDialog.tsx:34`: add the smtp fields to `SystemConfig['emailProvider']` and drop
  the inline cast.
- B8. `pages/messages/types.ts`: `LogStatus` reuses `MessageStatus` if it is the same set.
- B9. `pages/messages/*.tsx`: use `apiErrorMessage` (`utils/apiError.ts`) for non-blob
  calls; keep `apiMessage` only for exports. Same message text.
- B10. `Thread` type name clash: rename the inbox one (`services/inbox.service.ts`) to
  `NoteThread`.
- B11. `pages/messages/Thread.tsx:50-52`: build the options list in a `useMemo`, no push.
- B12. One frontend `isOwnerRole` (next to `isManagerUp` in `navModel.ts`), used in
  `pages/inbox/InboxView.tsx` and `NotificationSettings.tsx`. Same role set.
- B13. Unused exports (simplification report list, frontend part): drop `export` where used
  in-file; delete `isRangeKey` and `actionFromApi` only if they have no use at all.

## Skipped (with reason; Opus decided)

- Search changes (phone digit search in conversationService/messageLogQuery, CHANNELS order):
  they change results or order.
- Permission-grid gates on M9 routes, nav rule, Messages tabs by grid, workflow/connections
  gate cleanup: they change who can do what. Logged for COD-194.
- Legacy `/api/communications` and `/api/whatsapp` list/stats routes: outside the diff, and the
  frontend still calls some. COD-194.
- Inbox channel availability from Connections cards, inbox count source, subject-type registry,
  notification `assignedTo` column, slim workflow job data, `lastRunAt`, reminder batching,
  bulk-send per-campaign template check, `importJsonError` mount: bigger changes or schema
  changes. COD-194.
- whatsappOAuthState vs oauthState, `useInboxFeed` on `useLoad`, ThreadDrawer inline,
  `presentComment` respond helper: low value or risky.

## Report

Result first. Then: each item done / skipped (one line why), commits, check pass/fail lines.
