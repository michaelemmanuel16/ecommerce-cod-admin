# M7 rules for every agy job (read first)

You work in ONE lane worktree. The job file names your lane, branch and test database.

## Hard rules (breaking any = job fails)
- Commit only, on your lane branch. Do NOT `git push`, switch branch, merge, rebase, amend, or touch other worktrees.
- Do NOT edit any `.env*` file, `package.json`, `package-lock.json`, or `node_modules`. No new npm dependencies.
- Databases: only YOUR lane test database (in `backend/.env.test` of your worktree). No other host or database. Never the dev or production database.
- Schema: only lane A may change `backend/prisma/schema.prisma` or add migrations. Lanes B and C: if you think you need a schema change, STOP that task and report it under `open:`.
- Never send a real WhatsApp, SMS or email. Tests must stub the provider send functions (`whatsappService`, `smsService`, fetch to graph.facebook.com or Arkesel). Do not mock Prisma in integration tests.
- Do NOT delete, skip (`.skip`, `xit`) or loosen existing tests.
- Money is `Decimal(19,4)` with the existing `Money` helper. No JS float math on money.
- Every new model has a required `tenantId` and is in `TENANT_SCOPED_MODELS` (`backend/src/utils/prismaExtensions.ts`). Every query is tenant scoped.
- Follow existing patterns: routes -> controllers -> services (Prisma). Extend existing services; never write a parallel version. Permissions use `requireResourcePermission`.
- Frontend (when your job has UI): v2 tokens and existing components; match the mockup named in the task; no emojis; no `target=_blank`; works at 1440, 760 and 390 px.
- Read `AGENTS.md`, `docs/plan/M7.md` (your task rows: the "Done when" column is the acceptance test, and the "Decide at task time" table: use its suggested default), and `docs/prd/areas/08-rep-screen.md`.

## Commits
One commit per task, in the order given. Message: `feat: <summary> (COD-NN, M7-TNN)`. No Co-Authored-By lines.

## Checks you run (report the real output)
In `backend/`: `npx prisma generate`, `npx tsc --noEmit`, `npm run lint`, `npm run test:unit -- --forceExit`, then each new or changed integration test file by name: `npx jest --config jest.integration.config.js <files> --runInBand --forceExit`. Never run the whole integration suite.
If you changed `frontend/`: `npx tsc --noEmit`, `npm run lint`, `npx vitest run <changed test files>`.

## Output: end with exactly this block, nothing after it
```
DIGEST
commits: <sha subject> per line
files: <path (new|mod)> per line
decisions: <any choice the spec left open, one per line>
checks: generate=<ok|fail> tsc=<ok|fail> lint=<ok|fail> unit=<pass/total> integration=<pass/total per file> frontend=<...|n/a>
open: <anything not done or doubtful>
```
