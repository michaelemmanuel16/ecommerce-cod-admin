# M7 R2a — auto-confirm as a workflow action, BACKEND ONLY (COD-193)

Full intent: `docs/plan/M7-R2-autoconfirm-workflow.md` sections 1, 2, 3 (backend part) and 5 (backend tests).
This run is time-boxed. **Read ONLY the files listed below. Start editing within your first 15 steps.**
Do not explore the rest of the repo. Do not touch frontend files. Do not commit, push or run migrate.

## Edits (exact places)
1. `backend/src/services/autoConfirmService.ts`
   - `sendAutoConfirmForOrder(orderId, tenantId, opts: { channel?: 'whatsapp' | 'sms' } = {})`; channel default `'whatsapp'`.
   - Lines ~70-84: stop selecting/reading `autoConfirmEnabled` / `autoConfirmChannel`; keep `businessName`. Remove the `if (!config?.autoConfirmEnabled) return null;` gate.
   - Return a result the executors can map to `{ success, skipped, reason }` (e.g. return null => skipped).
   - Line ~181: delete the `onOrderEvent(AppEvent.ORDER_CREATED, ...)` block and imports it alone used.
2. `backend/src/server.ts` line 119: remove `import './services/autoConfirmService';`.
3. `backend/src/services/workflowService.ts`: add `case 'send_auto_confirm'` next to `case 'send_whatsapp'` (~line 395), and `'send_auto_confirm'` to `validActionTypes` (~line 694). Copy the shape of the send_whatsapp case.
4. `backend/src/queues/workflowQueue.ts`: add `'send_auto_confirm'` to `TENANT_SCOPED_SEND_ACTIONS` (line 14) and a case next to `case 'send_whatsapp'` (~line 351). Skipped = not an error.
5. `backend/src/services/adminService.ts` lines 231-232, 243-256, 307-308, 326-327: remove autoConfirmEnabled / autoConfirmChannel.
6. `backend/prisma/schema.prisma` (model SystemConfig): remove the two fields. New migration folder
   `backend/prisma/migrations/20261110120000_drop_auto_confirm_settings/migration.sql`:
   `ALTER TABLE "system_config" DROP COLUMN "auto_confirm_enabled", DROP COLUMN "auto_confirm_channel";`
   (check the real column names in the schema `@map`). Then `npx prisma generate`.

## Tests (backend only)
- `backend/src/__tests__/integration/autoConfirm.test.ts`: stop setting autoConfirmEnabled; call
  `sendAutoConfirmForOrder(id, tenantId, { channel })` directly. Keep every R1/R1b assertion.
- Add to the same file: a workflow with trigger `order_created` + action `send_auto_confirm` sends the template once;
  a second run skips; `channel: 'sms'` sends the SMS text; creating an order with no workflow sends nothing.
- `grep -rln "autoConfirmEnabled\|autoConfirmChannel" backend/src` must return nothing at the end
  (fix `m7MilestoneRules.test.ts`, `__tests__/e2e/repCallFlowSeed.ts` and any other hit).
- Test DB: `ecommerce_cod_test_b`. The drop-column migration is NOT applied there; Opus applies it. If a test needs
  the columns gone, say so in the report instead of migrating.

## Report back (digest only)
Files changed, migration name, tsc/lint/unit results, integration files run with counts.
