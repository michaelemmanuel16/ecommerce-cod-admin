# M9 wave 5, lane A: COD-83 T30 (Messages page, Conversations, Bulk send, Campaigns) and T31 (Overview tiles, Message log)

Read `M9-W5-common.md` first. Mockup `docs/mockups/v2/messages.html`. Backend: `/api/conversations`, `/api/messages` (figures and log, `messageReadRoutes`), the old Communications page `pages/Communications.tsx` and its services (bulk send, campaigns), `services/messaging/messageSender.ts`.

## Commit 1: T30 Messages page and Conversations
1. New page `/messages` (permission the same as the current Communications page). Nav `messages` points to `/messages`. Keep `/communications` working for now: wave 6 moves Templates and deletes the old page.
2. Tabs in this wave: Overview, Conversations, Message log, Bulk send, Campaigns. Templates and Opt-outs come in wave 6: do not show those tabs yet.
3. Conversations: list (customer, last message, time, channel, assignee, unanswered dot), filter Unanswered / Mine / All, search. Thread view: messages in order with status (sent, delivered, read, failed, replied), the message each reply answers when the API gives it. Reply box sends WhatsApp through the API; when the 24 hour window is closed, the box says so and offers only the approved templates the API allows. Assign (to a person the API allows), Mark done. A rep sees only conversations the API returns (the API scopes them); a rep can reply (P5).
4. Commit: `feat(M9): Messages page and Conversations (COD-83 T30)`.

## Commit 2: Bulk send and Campaigns tabs (owner option 1)
Move the basic Bulk Send and Campaigns tabs from `Communications.tsx` onto the Messages page as they are (recipient filter, SMS or WhatsApp send, campaign history), restyled to v2. The send must go through `messageSender` on the backend so the opt-out check (`isOptedOut`) and the approved-template rule apply: read the current bulk-send backend path; if it does not call `messageSender`, change it to (small backend change, with a test that an opted-out customer is skipped and counted). No new bulk features (no preview paging, scheduling, test send, price estimate, email composer).
Commit: `feat(M9): Bulk send and Campaigns tabs on Messages (COD-83 T30)`.

## Commit 3: T31 Overview tiles and Message log
1. Overview: tiles from the figures API (sent, delivered, read, failed, replied, and the rates the API gives) for a date range (Today, This week, This month, Last month). The tiles must equal the log totals for the same range and filters: both come from the same API definition; do not compute your own.
2. Message log: table with filters (channel, status, date range, search by phone or name), paging, and a row link to the order or customer. Empty state "No messages yet".
3. Commit: `feat(M9): Messages overview tiles and message log (COD-83 T31)`.

## Tests (besides the common list)
Thread shows statuses; closed window shows the template-only notice; reply calls the endpoint; tiles and log totals come from the same response numbers in the mock; bulk send opted-out skip (backend test).
