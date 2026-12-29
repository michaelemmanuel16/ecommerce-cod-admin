---
name: verify
description: Use before you say a CodAdmin change works, is fixed or is done. How to start the app, sign in, and check a change end to end as a real user. Use it for every ticket, bug fix and QA pass.
---

# Verify a CodAdmin change

The task or the Linear ticket says WHAT to check. This skill says HOW to check it.
Do not add feature lists or per-feature steps to this file.

**Rule: passing tests are not proof.** Proof is: you used the change in the running app, as the user who needs it, and you saw the right result.

## 1. Fast checks

Run these first. They are cheap.

```bash
cd backend && npx prisma generate && npx tsc --noEmit
cd frontend && npx tsc --noEmit
cd backend && npm run lint && cd ../frontend && npm run lint
cd backend && timeout 900 npx jest --config jest.unit.config.js --forceExit > /tmp/unit.log 2>&1; tail -40 /tmp/unit.log
```

- Run `npx prisma generate` before `tsc` after any change to `schema.prisma`. An old client hides type errors that fail the Docker build.
- Then run the test files for the code you changed, by name.
- Backend Jest does not exit by itself. Always use `--forceExit` and a time limit. Write the full output to a log file, then read the log. Do not pipe a run into `grep`.
- Plain `jest` also runs integration files against one database and gives false failures. Use the unit config.
- Do not run the full suite on the developer's machine. CI runs it on the draft pull request. Read every check (`gh pr checks <number>`), and wait for the pending ones.

## 2. Start the app from your branch

```bash
cd backend && npm run dev      # port 3000
cd frontend && npm run dev     # port 5173
```

- If port 3000 is in use, do not stop the other program. Use:
  `PORT=3005 npm run dev` and `VITE_API_URL=http://localhost:3005 VITE_WS_URL=http://localhost:3005 npm run dev`.
- The containers from `docker-compose.dev.yml` serve built images, not your working tree. If you check through Docker, rebuild `backend` and `frontend` first, or you test old code.

## 3. Sign in as a test user

- Use the QA users in the local database: `qa-admin@codadmin.local`, `qa-manager@codadmin.local`, `qa-salesrep@codadmin.local`.
- If they are missing, create them yourself. Upsert them with `prismaBase` in a `npx ts-node --transpile-only` script, in the tenant that has the most orders, with a bcrypt hash of a password you generate. Keep the password out of the repo.
- Do not wait for a person to sign in. Do not use a real person's account.

## 4. Use the change as the user

Use a browser tool that drives a real browser and takes screenshots. On the owner's Mac, use gstack `/browse`. In a cloud session gstack is not there: use `webapp-testing` (Playwright), which is in this repo.

1. Sign in as the role that uses the change (admin, manager, sales rep, inventory manager, delivery agent, accountant).
2. Do the task the ticket describes, from the first click to the final result.
3. Use data with the shape of real data: orders without a form, manual orders, old orders, orders closed by CSV. Rows made for a test are not enough.
4. For every form: edit, save, reload the full page, then read the value in every place that shows it. A success message is not proof. Put the value back after.
5. Read every label, amount and status against the business rule. The same number on two screens must match.
6. Look at the pages, tabs, drawers and pop-ups around the change. Find what the ticket did not list.
7. Read the browser console. An error there is a finding.
8. Look at each screenshot yourself before you report it.

## 5. Where you may test

| Place | Rule |
|---|---|
| Local | Anything. |
| Staging (`https://staging.codadminpro.com`, branch `develop`) | After a deploy, walk the feature yourself before you tell a person it is ready. Do not create test orders: staging orders send real SMS and pixel events. |
| Production | Read only. Never create, change or delete anything. |

## 6. Report

- What you did, and what you saw. Attach the screenshots.
- Each finding, with the steps to see it.
- What you could not check, and why. Give a person only those steps.
- Fix every finding from your change before you say it is done. Write a failing test first, then the fix.
