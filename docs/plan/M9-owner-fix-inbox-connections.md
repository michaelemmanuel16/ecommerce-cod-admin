# M9 owner fix (2026-11-15): Inbox length + AI Assistant card

Branch: feature/m9-inbox-and-messages (head 42a2c858). Work in the main checkout. Commit each item separately, end each commit
message with the attribution lines. Do NOT push. Do NOT merge. Do not touch untracked docs/plan files except this spec.
Local stack runs already: backend 3005, frontend 5173 (do not restart them unless needed). Local DB ecommerce_cod.
QA login: qa-owner@codadmin.local, password in /private/tmp/claude-501/-Users-mac-work/bb3a8fe1-e227-479a-b7b4-7f5f3c88c18e/scratchpad/qa_pw.txt

## 1. Inbox is too long (frontend/src/pages/inbox: InboxView.tsx, InboxRow.tsx, its css)
1. Compact rows: 2 lines, about 64 px tall. Line 1 = title + time (right). Line 2 = message text (ellipsis on one line, full text in title attr) + tag. Keep the action buttons (read, done, snooze, remind, thread) on the right, same behaviour.
2. The list card scrolls inside its own box that fits the viewport height (below the top bar). The page itself does not scroll on desktop. "Show older" stays at the bottom inside the box.
3. The left Inbox menu stays visible (sticky / own column) while the list scrolls.
4. At 760 px and phone width keep a normal page scroll if the fixed-height box does not fit; nothing scrolls sideways.
5. Light + dark mode both correct.

## 2. Plain wait units (backend/src/services/queueAlertService.ts)
Message shows the wait in plain units: under 60 min "41 min"; under 24 h "3 h 5 min" (or "3 h" when 0 min); else "21 days" (round down). Keep data.waitMinutes as number. Unit test for the formatter.
Existing local rows keep their old text; that is fine.

## 3. Same order shown twice in the Inbox
Each queue alert creates 1 notification row per recipient (owner/admin/manager). Check what the owner sees in each view
(Inbox default, Alerts, Everyone if present). Find why order #15991 / #15995 show 2 times for the owner in the Alerts view.
- If the owner sees other people's copies: the owner's personal views (Inbox, Alerts, Assigned, Reminders, Snoozed, Done) must show only rows for the owner. Only an explicit Everyone view shows others, and there each row must name who it is for.
- If it is the seed data (scratchpad/seed_inbox.ts) making duplicates, say so and do not change app code.
Report the cause in 2-3 sentences.

## 4. Connections: AI Assistant is a normal card (frontend/src/pages/connections/CardsTab.tsx, parts.tsx, connections.css, components/settings/integrations/McpIntegration.tsx)
1. Remove the wide AI Assistant panel under the grid. Add an "AI Assistant" ConnCard in the grid as the last card (row 2, column 3 after Meta Ads). Same size as all other cards (224 px, 1 column). Grid = 3 equal columns, full rows.
2. Card body: Keys = count, Last used = most recent last-used (or "Never"). Status pill: "Connected" when >=1 key, else "Not connected". Footer "Manage >".
3. Click opens a modal with the current McpIntegration content (key list, Generate key, delete, "Roles and tools" link). Same rights as now; read-only line if the user cannot manage keys.
4. Keyboard: card is role=button, Enter/Space opens, Esc closes (same as the other cards).

## Checks
- Update/add tests: InboxView/InboxRow tests, CardsTab test (AI Assistant card + modal), queueAlertService formatter test.
- Run touched test files only (vitest for frontend, jest --forceExit with a timeout for backend), plus frontend tsc + lint on touched files, backend tsc.
- Browser check with qa-owner at 1440 and 760, light and dark: Inbox scrolls in its box, menu stays; Connections 3x2 equal cards; AI Assistant modal opens and lists keys. Save screenshots in the scratchpad dir.
- Report: commits, test results, the cause for item 3, screenshot paths.
