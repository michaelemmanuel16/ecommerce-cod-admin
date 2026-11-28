# M9 wave 5 and 6 (UI): rules for every lane

- Worktree `.claude/worktrees/m9-<lane>`, branch `m9/<lane>`. First run `git merge feature/m9-inbox-and-messages` (all backend work is merged there, head 7ee1508e or later). Then in `backend`: `npx prisma generate` and `migrate deploy` on your test DB `ecommerce_cod_test_<lane>`.
- **No schema changes.** Backend changes only when a UI needs a small missing field or route; keep it small, test it, and name it in the report.
- Read first: repo `CLAUDE.md`; `docs/plan/M9.md` rows for your tasks (the "Done when" column is the acceptance test); the mockups in `docs/mockups/v2/` (+ `app.css`, `DESIGN-SPEC.md`). Read the backend routes, controllers and services for exact response shapes before you write a client; never guess a shape.
- Look: the mockup is the look. Copy the structure of a restyled v2 page (`pages/Reports.tsx`, `pages/Marketing.tsx`: `useV2Page()`, v2 tokens, hand-written `components/ui`). Plain words, no emojis, no hex outside the tokens, light and dark, works at 1440 px and 760 px. No dead buttons: a control that has no backend is left out, not shown disabled.
- If a mockup part needs a backend that is not built (parked T11-T13, T32, T33, or a later milestone), leave it out. No placeholders.
- Shared files: `App.tsx`, `components/shell/navModel.ts`, `commandPaletteModel.ts`. Add only your own lines; do not reorder or reformat. Small merge conflicts there are expected.
- Data: React Query (or the store pattern the page area already uses). Invalidate the right queries after a write. Toast on success and on the API error message.
- Tests: Vitest + Testing Library with the API mocked, for each page: renders data, empty state, one write calls the right endpoint, a user without permission sees no write controls.
- Checks: frontend `npx tsc --noEmit && npm run lint`, then only your new and touched test files with `npx vitest run <files>`. If you touched backend: `npx prisma generate && npx tsc --noEmit && npm run lint` and the touched tests by name (`timeout 900 npx jest --runInBand --forceExit <files>`). Never the full suites.
- Browser check: run the app (`codadmin/CLAUDE.md` says how; use port 3005 if 3000 is busy) against your test DB or local DB, log in as owner, open each page, use each control once, at 1440 and 760 px, light and dark. Save screenshots in `.claude/worktrees/m9-<lane>/qa-shots/` (not committed). Report anything you could not check.
- Commits as named in your spec, with the trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- Do not push. Report: commit shas, files changed, check output, screenshot paths, backend changes, anything you changed from the spec and why.
