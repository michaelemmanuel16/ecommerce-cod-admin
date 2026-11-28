# M7 wave 1, lane C: COD-64 T07

Lane C. Worktree: `.claude/worktrees/m7-c`. Branch `m7/lane-c`. Test DB `ecommerce_cod_test_c`. No schema changes (`createdById` on customers exists from M3).

Read `docs/plan/M7-agy-rules.md` first. One task, one commit:

### T07: customer and order creation for reps
- Reps can add and edit customers, never delete (403). A rep sees the customers they created (`createdById`) plus customers on their own orders; today they cannot see ones they add, fix that.
- Duplicate phone on create returns the existing customer (200 with a `duplicate: true` flag and the record), not a 409 error. Phone normalising matches checkout (`formatPhoneNumber` / the checkout phone rule). A phone with letters is a 400.
- A rep-created order gets `customerRepId` = the rep and appears in their queue. Archived products and packages are not selectable (400). The stock check is the same function checkout uses (no second version).
- Webhook order intake: phone only is required (Decide-at-task-time default).
- Integration tests for each rule, with two reps to prove scope.
