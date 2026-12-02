# T51 findings — fix spec (owner approved 2026-11-16)

Branch `fix/t51-findings` (from origin/develop 037f3ea5). Worktree `.claude/worktrees/t51-fix`.
One PR to `develop`. Every change traces to one item below. No other edits.

## a. PROVIDER_ENCRYPTION_KEY reaches the containers
- Today `docker-compose.staging.yml:59` and `docker-compose.prod.yml:87` read `${PROVIDER_ENCRYPTION_KEY}`, but no deploy step exports it. The GitHub secret `PROVIDER_ENCRYPTION_KEY` exists.
- Fix: add `export PROVIDER_ENCRYPTION_KEY="${{ secrets.PROVIDER_ENCRYPTION_KEY }}"` next to every `export ARKESEL_CALLBACK_TOKEN=` line in `.github/workflows/backend-ci.yml` (229, 264) and `frontend-ci.yml` (206, 239). Check that each block passes it to the remote shell the same way as ARKESEL_CALLBACK_TOKEN.
- `decryptProviderSecrets` (`backend/src/utils/providerCrypto.ts:186`) already passes plaintext through, so turning the key on is safe for old rows.
- Add a one-time script `backend/src/scripts/encryptProviderSecrets.ts` (follow existing scripts in that folder for style; use `withoutTenant`). For every SystemConfig row and every provider type in SENSITIVE_FIELDS: run `encryptProviderSecrets` and save only if a value changed. Flags: `--dry-run` (default) prints counts per provider type, never values; `--apply` writes. Exit with an error if the key is not set. Idempotent. Do NOT run it anywhere; the owner/Opus runs it on staging after deploy. Unit test it.

## b. Meta-login WhatsApp connect saves the WABA ID
- The OAuth flow (`backend/src/routes/whatsappRoutes.ts:29-32`, controller `selectPhoneNumber` and the phone list) saves no `wabaId`. Then `syncWhatsappTemplates` (`backend/src/services/messaging/templateService.ts`) fails "WhatsApp is not set up".
- Fix: when the user picks a phone number, store the WABA ID it belongs to as `wabaId` in the whatsappProvider config (the same key manual mode uses). The phone list call already walks WABAs; carry the WABA ID with each phone. Test it.

## d. Saved message body shows `{Manny}`
- `backend/src/services/whatsappService.ts:281` replaces `{n}` before `{{n}}`. Replace `{{n}}` first (or use one regex `\{\{n\}\}|\{n\}`). Test with a body containing `{{1}}`.

## e. WhatsApp bold in Conversations
- In the Conversations thread bubble (`frontend/src/pages/messages/Thread.tsx`), render `*text*` as bold (WhatsApp rule: single-line, asterisks touching non-space). Use React elements, never `dangerouslySetInnerHTML`. Keep the text otherwise as is. Test it.

## f. Conversation does not scroll; list goes out of view
- `frontend/src/styles/messages.css:11-12`: `.inbox` is a 660px grid; `.pane` has no `min-height:0`, so the thread pane grows past the box and `.msgs` (line 40) never scrolls. Fix: `min-height:0` on `.pane` (and `overflow:hidden` on `.inbox` if needed) so `.msgs` scrolls inside.
- `Thread.tsx:52` `scrollIntoView` scrolls the whole page. Replace with setting the `.msgs` container's `scrollTop = scrollHeight`.
- Verify in a browser: local backend `PORT=3005`, frontend with `VITE_API_URL=http://localhost:3005 VITE_WS_URL=http://localhost:3005` (port 3000 is busy, never stop it). Use a conversation with 15+ messages. The page must not scroll; the thread must.

## g. "Said NO" order with no rep reaches a person
- `backend/src/services/messaging/inbound.ts:190`: `needsAnswer = !isStop && !isStart && !handledByAutoConfirm`. When the auto-confirm reply is `change` or `cancel` and the target order has no `customerRepId`, nobody sees it (rep queue `repService.ts:911` is per rep).
- Fix: make `runAutoConfirm` return enough to know this case; then treat it as needs-answer: set `unanswered: true` and call `notifyCustomerReply` (already used below line 201). Orders with a rep keep today's behaviour. `yes` keeps today's behaviour. Test both cases.

## h. No automatic SMS fallback
- Remove the auto SMS fallback in `backend/src/services/whatsappService.ts:183-198` (rethrow the WhatsApp error) and in `backend/src/services/autoConfirmService.ts` (`sendSmsFallback`, lines ~136-173). Auto-confirm: if WhatsApp fails, release the claim exactly as the "both failed" path does today, and log the failure. If the target channel is SMS (no WhatsApp), keep sending SMS only if that is an explicit tenant channel choice; if the code only reached SMS as a fallback, remove it. Report what you found.
- Keep the manual "Send as SMS" action (`backend/src/services/messaging/messageActions.ts:149`).
- Remove imports/helpers that become unused. Update the tests that expected a fallback.

## i. Disconnect for SMS (Arkesel)
- Add a Disconnect button to `frontend/src/pages/connections/SmsDialog.tsx`, shown when SMS is connected. Copy the WhatsApp dialog pattern (`WhatsAppDialog.tsx:65-75,144`): busy state, toast "SMS disconnected", error text.
- Backend: an admin-only endpoint that clears `smsProvider` in SystemConfig for the tenant and clears the Arkesel config cache (`arkeselSmsProvider.ts` `configCache`). Follow how the WhatsApp disconnect is routed and permissioned. The card must then show "Not connected". Test it.

## Done when
- `npx prisma generate`, then `npm run build` in backend and frontend pass.
- Touched-file tests pass locally (`--forceExit`, time-boxed). Full suite runs on CI.
- Browser check of e, f, i on local.
- Commit per item, push the branch, open a DRAFT PR to `develop` titled "fix: T51 findings (encryption key, WABA id, inbox, no SMS fallback, SMS disconnect)". Report the PR URL and CI status.
