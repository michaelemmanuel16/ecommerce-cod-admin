# M7 wave 2, lane C: COD-68 task T21

Lane C. Worktree `.claude/worktrees/m7-c`, branch `m7/lane-c`, test DB `ecommerce_cod_test_c`. No schema changes; the Operations settings API is from T05 (wave 1, lane A, now merged). Read `docs/plan/M7-agy-rules.md` first. One commit.

### T21: Settings Operations tab
- New tab in `frontend/src/pages/Settings.tsx`, same pattern as the other Settings tabs: operating hours per weekday (closed days allowed), queue wait alert minutes, first-call target minutes, default days to pay, low stock cover days, auto-confirm switch and channel (WhatsApp or SMS). Use existing settings keys; add backend keys only if missing and only in the existing settings model fields (if a schema change is needed, stop and report).
- All keys save and reload. Overnight hours show the server error inline. Public holidays: one line of help text "Public holidays are not counted yet".
- Wording says "delivery success", never "delivery rate".
- Frontend checks apply; add a vitest for save and reload and for the overnight error.
