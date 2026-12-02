# M8b T16: clear buyer IP and browser details after 90 days (one builder, lane N)

Owner decision (2026-11-29): clear the buyer IP address and browser text (user agent) on finished orders after 90 days, in both `orders` and `form_submissions`. Ticket: COD-208 follow-up (claude-review note), commit tag `(COD-226)` because it extends the outbox purge.

Start from `feature/m8b-meta-attribution` at `3da69c3c` or later.

`git worktree add .claude/worktrees/m8b-n -b m8b/lane-n feature/m8b-meta-attribution`

Read first: repo `CLAUDE.md`, `docs/plan/M8b-W2-lanes.md` "Common rules" and "Notes from T01", `docs/plan/M8b-T13-simplify-fixes.md` "DB rule" (use `ecommerce_cod_test_n`). NEVER run any command against `ecommerce_cod` or `ecommerce_cod_test`. Show `grep DATABASE_URL backend/.env backend/.env.test` before the first prisma or jest command.

General rules: no schema change, no migration, never call the real Meta API, never print tokens, never the full suite, no dev servers, do not kill processes you did not start. Do not push or merge. One commit: `feat(M8b): clear buyer IP and user agent after 90 days (COD-226)`.

## What to build
In `backend/src/services/metaCapiEventSender.ts`, next to `purgeOldCapiEvents`:

1. Add `export async function clearOldBuyerNetworkData(tenantId: string, now: Date = new Date()): Promise<{ orders: number; submissions: number }>`.
   - Cutoff = `now - CAPI_OUTBOX_RETENTION_DAYS` days (reuse the same constant; one 90-day rule).
   - Finished order = `deletedAt` not null, OR `status` in `delivered`, `digital_delivered`, `returned`, `cancelled`, `failed_delivery`, `payment_failed`. Put this list in one named constant in the file.
   - `orders`: `updateMany` where `tenantId`, finished, `updatedAt < cutoff`, and (`clientIp` not null OR `clientUserAgent` not null) -> set both to null.
     - IMPORTANT: `updatedAt` is `@updatedAt`. Check that `updateMany` does not also need to keep `updatedAt` unchanged. Prisma `updateMany` DOES set `@updatedAt`. That is acceptable (the row is not picked again because the IP filter excludes it), but say in the report whether `updatedAt` changes, and check nothing else reads order `updatedAt` for business logic (grep `updatedAt` in services for orders: KPI, sort orders, sync jobs). If something does, use `prisma.$executeRaw` with an UPDATE that sets only the 2 columns and leaves `updated_at`, and say so. Also check DB triggers on `orders` (migrations folder, grep `CREATE TRIGGER`) do not fire on these columns in a harmful way (the status version trigger fires only on status change; confirm).
   - `form_submissions`: `updateMany` where `tenantId` (check the model has a tenant id; if not, scope through the order or the form's tenant, and say how), `createdAt < cutoff`, (`ipAddress` not null OR `userAgent` not null), and (`orderId` null OR order is finished) -> set both to null.
   - Log one line with the 2 counts when either is above 0. No IP values in the log.
2. In `backend/src/queues/metaCapiEventQueue.ts` `processMetaCapiPurge`: call it inside the same `forEachTenant` after `purgeOldCapiEvents`. An error in one must not stop the other for that tenant (try/catch each, log, continue), or say why the existing `forEachTenant` already gives this.
3. Do not touch the 30-minute duplicate-order check in `publicOrderController.ts` (it reads only recent rows).

## Tests (integration, in `metaCapiOutboxPurge.test.ts` or a new file next to it)
- Old finished order (each of: delivered, cancelled, deleted) -> IP and UA null.
- Old open order (e.g. `out_for_delivery`) -> kept.
- New finished order (updated 10 days ago) -> kept.
- Old form submission of a finished order -> cleared; of an open order -> kept; with no order -> cleared; new one with no order -> kept.
- Other tenant's old finished order and submission -> kept.
- Other order fields (status, totals, phone, attribution fbc/fbp) unchanged.
- Queue test: the purge processor calls both functions per tenant.

## Checks (paste pass/fail lines)
- Backend: `npx prisma generate && npx tsc --noEmit && npm run lint`.
- Jest `--runInBand --forceExit` under `timeout 900`, DATABASE_URL on `ecommerce_cod_test_n`: `src/__tests__/unit`, plus metaCapiOutboxPurge, metaCapiEventQueue, metaCapiEventSender, ordersMutationApi, checkout form tests (grep), publicOrder tests (grep). Never the full suite.

## Report
sha; what was built; the `updatedAt` answer and trigger check; check lines; files changed; `grep DATABASE_URL` output.
