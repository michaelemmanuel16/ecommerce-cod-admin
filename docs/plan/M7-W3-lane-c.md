# M7 wave 3, lane C: COD-69 task T22 (backend tests)

Lane C. Worktree `.claude/worktrees/m7-c`, branch `m7/lane-c` (holds waves 1 and 2 merged), test DB `ecommerce_cod_test_c`. No schema changes. Tests only: do not change app code. If a test shows a real bug, keep the test, mark it with a comment `// BUG: <one line>`, leave it failing, and report it under `open:`. Do not "fix" the test to pass. Read `docs/plan/M7-agy-rules.md` first. One commit.

Read: `docs/plan/M7.md` (Goal, "Done when", row T22) and the existing M7 integration tests in `backend/src/__tests__/integration/` (autoConfirm, inboundWhatsapp, kpiTimeToFirstCall, refusalRule, m7T12RepInboxAndStats, m7RepOrderCustomerCreation, m7CommissionEntries, m7CallOutcomeService, m7UpsellService, and the wave 2 rep API tests). Do not repeat a test that already exists; add only what is missing. List what you found already covered in `decisions:`.

### T22: tests to add (new file `backend/src/__tests__/integration/m7MilestoneRules.test.ts`, more files only if one gets too long)
1. Commission fixture: build the fixture from "Done when" through the real services (calls, upsell, delivery, payout), not by inserting entries: Adwoa owed 2,024 + 610 - 600 paid = GH₵2,034; Nana 104 + 30 = GH₵134; payable 2,168. Read the values through the rep earnings API (T11) and the payout view.
2. P6: an order confirmed by a customer YES (WhatsApp inbound and public confirm) creates no commission entry, then delivers: still none.
3. P2: a NO reply does not cancel. The order stays `pending_confirmation`, `saidNo` and `requiresManualCall` are true, and it shows in the rep queue Said NO tab.
4. P4: an order created at night (outside operating hours) sends the auto-confirm message at once (provider stub called once at create time).
5. First-call clock: an order at 21:00 with opening at 08:00 counts from 08:00; a YES reply counts as auto-confirmed, not as a call.
6. Refusal rule end to end: 3 refused deliveries through the state machine, then a new order gets `requiresManualCall`; override restarts the count.
7. Rep row scope: rep A never sees rep B's orders in queue, call card (403), my orders, earnings, numbers, inbox.
8. Two tenants: tenant B data never shows for tenant A in the rep API, calls stats, leaderboard and customers.

Stub every WhatsApp/SMS send. Do not mock Prisma.

## Checks
generate, tsc, lint, unit, and your new integration files against `ecommerce_cod_test_c`, `--runInBand --forceExit`. Report real pass/total, including any `// BUG` failures. End with the DIGEST block.
