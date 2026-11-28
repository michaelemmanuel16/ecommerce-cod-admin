# M7 R2 — Auto-confirm becomes a workflow action (COD-193, owner approved 2026-11-10)

Owner decision: auto-confirm is sent by a **workflow**, like every other WhatsApp message.
Remove the Settings switch. Nothing is sent unless an active workflow has this action.

Do this AFTER R1 (`M7-R1-owner-fixes.md`) is in the tree. Read `docs/plan/M7-agy-rules.md` first.
Do not commit, push, or switch branches. Do NOT run migrate against any DB; Opus applies migrations.

## 1. New action type `send_auto_confirm`
- Config: `{ channel: 'whatsapp' | 'sms' }`, default `'whatsapp'`.
- Add it in BOTH executors:
  - `backend/src/services/workflowService.ts` (switch ~line 388, and `validActionTypes` ~line 694).
  - `backend/src/queues/workflowQueue.ts` `executeAction` (~line 322) and `TENANT_SCOPED_SEND_ACTIONS`.
- Both call `sendAutoConfirmForOrder(orderId, tenantId, { channel })` from `autoConfirmService.ts`.
  Return `{ success, skipped, reason }` like the other send actions. A skipped send is not an error.

## 2. `autoConfirmService.ts`
- Take the channel as a parameter. Remove the `systemConfig.autoConfirmEnabled / autoConfirmChannel` read.
- Keep every other eligibility rule as is: physical COD, not `requiresManualCall`, status `pending_confirmation`,
  `autoConfirmSentAt` null (one send per order), phone present, opt-outs, SMS fallback, template from R1.
- Remove the `onOrderEvent(AppEvent.ORDER_CREATED, ...)` subscription and the `import './services/autoConfirmService'`
  side-effect import in `server.ts` if nothing else needs it. The workflow trigger `order_created` now drives the send.
- The send still sets `autoConfirmSentAt`, so the webhook's button handling keeps working unchanged.

## 3. Remove the Settings switch
- Backend `adminService.ts`: drop `autoConfirmEnabled` / `autoConfirmChannel` from get/update operations settings and their validation.
- Frontend `pages/settings/OperationsTab.tsx` and `services/admin.service.ts`: remove the auto-confirm block and type fields.
- Schema: drop columns `auto_confirm_enabled` and `auto_confirm_channel` from `system_config` in a NEW migration
  (next timestamp after R1's migration). Remove the two fields from `schema.prisma`. Run `npx prisma generate`.

## 4. Workflow builder UI (frontend/src/components/workflows)
- `ActionsStep.tsx`: add action "Send auto-confirm message" (type `send_auto_confirm`), default config `{ channel: 'whatsapp' }`.
- `ActionConfigModal.tsx`: title "Configure auto-confirm message"; one select "Channel": WhatsApp / SMS.
  Help text: "Sends the confirm request with Confirm, Change and Cancel buttons. Each order gets it once. SMS asks the customer to reply YES or NO."
- `ActionSequence.tsx` and `steps/ReviewStep.tsx`: label "Send auto-confirm message", summary shows the channel.
- `validation/schemas.ts`: accept the new type and its config.

## 5. Tests (touched files only)
- Update `autoConfirm.test.ts`, `m7MilestoneRules.test.ts`, `repCallFlowSeed.ts`, `SettingsOperations.test.tsx`, `repNumbers.test.tsx`
  so they no longer use the setting.
- New: workflow with trigger `order_created` + `send_auto_confirm` sends the template once; second run skips;
  `channel: 'sms'` sends the SMS text; no workflow = no send.
- Frontend: the action shows in the builder, saves `{ type: 'send_auto_confirm', config: { channel } }`, Operations tab has no auto-confirm switch.

## Report back (digest only)
Files changed, migration name, commands run with pass/fail counts, anything done differently and why.
