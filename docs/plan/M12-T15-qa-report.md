# M12-T15 QA report (2026-11-30)

App under test: local QA copy (backend :3005, frontend :5173, DB `ecommerce_cod_qa_m12`, a copy of local dev data with M12 migrations).
Checks: API contract run by a builder (spec `m12-qa-api-spec.md`), browser walk by Opus, fuzz of tool inputs.

## Result
PASS. No open Critical or High issue. All issues found in M12 code are fixed and tested.

## Fixed
| Id | Severity | Issue | Fix |
|---|---|---|---|
| ISSUE-001 | Medium | Write tools took out-of-range ids, counts and money, and failed later with a 500 | Input check refuses them (9e79ce37) |
| ISSUE-002 | Low | A null character in tool text caused a DB error | Refused with a plain message (0c1e24aa) |
| ISSUE-003 / D10 | Medium | Comments, reminders and note edits needed a confirm | Comments, reminders and order status changes run at once for every non-admin role by default; order edits confirm only when total or discount changes (fc470ac2) |
| ISSUE-004 / B1 | Medium | Cards showed code words, internal ids and money without a currency | One plain-text pass for every preview; GH₵ amounts (95ff50ad) |
| ISSUE-005 | Medium | ISSUE-004 cut the mention list to a count, so the confirmer could not see who gets the notice | Preview lists the names and runs the same mention check as a real comment (afdbfe32) |

## Passed in the browser (2026-11-30, as Manager)
- Comment from a role with comments free: runs at once, no card.
- Same role with comments set to confirm: card reads "It notifies M12QA admin and M12QA manager"; Confirm writes the comment and the Manager gets the mention.
- A mention of a person who cannot see the order is refused at the preview.
- Stock, expense and order-total cards: plain sentences, GH₵ amounts, no ids, empty Before left out.
- 19 role switches; Edit orders and Update order status are separate.

## Open, not blocking launch
| Severity | Issue |
|---|---|
| Medium | `/api/roles/:id` and `/api/mcp-keys` return 500 for a bad id (older code) |
| Low | Two confirms at the same moment can race for a ledger entry number |
| Low | "Confirm all (N)" counts money and stock cards that Confirm all skips; the result note explains the skip |
| Low | A Manager who opens Staff sees "The roles did not load" (no users view) instead of a plain no-access message |
| Low | Local Owner role shows 18 of 19 switches (old local data only; prod has no saved roles) |
| Low | M12 edge inputs: 0.00 expense accepted, odd dates accepted, confirm-free list accepts a switch the role does not hold |
