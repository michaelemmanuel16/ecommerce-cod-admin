# M9 wave 6, lane C: COD-82 T44 (Connections page, all cards) and T45 (Webhooks tab, Activity log)

Read `M9-W5-common.md` first. Your branch has your wave 5 Workflows work (merged into the feature branch at its head; still run the merge). Mockup `docs/mockups/v2/connections.html`. Backend: `/api/connections` (connections API, activity log, CSV card), `/api/payment-connections` (Paystack, key prefix rule), `/api/settings/sms/report-url`, `/api/settings/smtp/test`, WhatsApp OAuth (`whatsappOAuthController.ts`; callback now redirects to `/connections?error=start_again` when the state is lost), the M8 Meta Ads card (grep `meta-ads` in `frontend/src`), `/api/webhooks` (webhook config, logs, retry).

## Commit 1: T44 Connections page `/connections`
1. Nav `connections` points to `/connections`. Cards: SMS (Arkesel; shows the delivery-report URL with a copy button), WhatsApp (OAuth connect, pick phone number, status; `?error=start_again` shows "The login expired. Start again."), Email (Resend platform sender by default; SMTP option with fields and "Send test email" showing the server error text), Paystack (keys through `/api/payment-connections`; wrong prefix message from the API), Meta Ads (move the M8 card here as it is), checkout summary, partner CSV. No partner key card.
2. A card in error shows the reason from the API and a Retry.
3. The Settings Integrations tab and the `/webhooks` route redirect to `/connections` (webhooks to its Webhooks tab). Fix the old `PaystackIntegration.tsx` path: it posted `paystackProvider` to settings, which now answers 400; the Paystack card replaces it; delete the old component if nothing else uses it. Decide the old manual WhatsApp provider save path: if the WhatsApp card covers it, delete it; list what you deleted. Update the M8 Connect redirect (`/settings?tab=integrations&section=meta-ads`) to the new page.
4. Commit: `feat(M9): Connections page (COD-82 T44)`.

## Commit 2: T45 Webhooks tab and Activity log
1. Webhooks tab on `/connections`: list, create, copy URL and key, edit, delete (confirm), logs per webhook, retry a failed delivery.
2. Activity log tab: tabs All, Failed, Warnings with counts from the API; rows with time, connection, level, message.
3. Commit: `feat(M9): webhooks tab and activity log (COD-82 T45)`.

## Tests (besides the common list)
start_again message; SMTP test error shows; Paystack wrong prefix message; card error shows reason and Retry; `/webhooks` and Settings Integrations redirect; activity tab counts.

## Commit 3: wave 5 follow-ups (Opus review of T41-T43)
1. Delete `src/examples/WorkflowBuilderDemo.tsx` and the pieces only it uses (`ConditionBuilder`, `TriggerSelector`, `WorkflowCanvas`, `AssignUserAction`); grep proves no other import.
2. Fix the backend workflow template data (`backend/src/data/workflowTemplates.ts`): no placeholder phone numbers, no WhatsApp template key that does not exist (`order_confirmation`: use a real approved-template reference or make that template need the user to pick one), and replace area-based assign with "Region is X" + "Assign to" (split Evenly). Update the gallery test.
3. Run history table: keep the Steps and Retry columns in view at 1440 px (make the last column sticky, or drop low-value columns into the run detail).
4. Browser check the wave 5 parts you could not: light mode and 760 px for list, gallery, builder and run history (if `resize_window` does not work, open devtools device mode or set the window size with JavaScript `window.resizeTo` in a popup, or use the agent-browser skill with a viewport flag); click the Run dialog from the list row, the order drawer and the bulk bar once each.
5. Commit: `fix(M9): workflow templates, demo pieces removed, run history columns (COD-84)`.
