# Security principles and threat model

Written 25 Dec 2026. The owner answered the open questions on the same day.

Use this file to decide how careful to be. Be strict about the threats listed here. Do not add friction for things this file says are trusted or accepted.

## What we protect

1. **One tenant's data from another tenant.** This is the most important rule.
2. **Customer personal data:** names, phone numbers, addresses, buyer IP.
3. **Money records:** orders, payments, journal entries, cash held by agents.
4. **Keys of outside services** that tenants connect (payments, SMS, WhatsApp, Meta).
5. **Production data.** Agents read production; they never create, change or delete there.

## Who can attack

| Actor | Treat as |
|---|---|
| Anyone on the internet, on public endpoints | Hostile |
| A signed-in user of another tenant | Hostile |
| Staff inside a tenant, outside their role | Limited by the permission grid |
| Senders of webhooks | Hostile until the signature or token is checked |
| URLs that a tenant admin enters (workflow HTTP calls) | Hostile; private addresses are refused |

## What is trusted

- Platform admins. They cross tenants by design.
- `super_admin` inside its own tenant.
- System actors: scripts, queue jobs (with a tenant) and service calls.
- Our own nginx and Cloudflare, for the client IP.

Do not add checks against these. Do not ask for confirmation steps to protect a tenant owner from their own data.

## Rules for every change

1. **Tenant scope.** Every query for tenant data goes through the Prisma tenant extension. If you write raw SQL, use `prismaBase`, or add a model, you must add the tenant filter yourself and test that another tenant cannot read the row.
2. **A new model with tenant data** gets a `tenantId` and goes in the scoped-model list in `prismaExtensions.ts`. The list is kept by hand.
3. **New endpoint:** it needs login and a permission check, unless the ticket says it is public. Check ownership in the service.
4. **Public endpoint:** validate all input with Zod, rate limit it, and return no data from another tenant.
5. **Webhook:** verify the signature or token before you act.
6. **Outside keys:** encrypt at rest with `providerCrypto`. Send only a mask to the browser. Never log a key.
7. **Logs and errors:** no keys, no tokens, no full customer records.
8. **Uploads:** images or PDF only, 15 MB, and check the file bytes.
9. **Never weaken a check to make a test pass.**

## Known weak points (be extra careful here)

- Raw SQL is used in many backend files. The tenant extension does not cover raw queries.
- `OrderItem`, `FormPackage` and `FormUpsell` have no `tenantId`. Reach them only through their scoped parent.
- `tenantId` is nullable on some models, for example `Order`. A row with no tenant is hidden from tenant reports.
- An access token works for up to 15 minutes after its session is revoked.
- Slow-query logs include query values, which can hold personal data.

## Accepted for now

These are known. Do not "fix" them inside another ticket. Report them if your change makes them worse.

- Login tokens are kept in browser storage.
- Order-import webhooks work with a secret URL or API key; the signature is optional.
- `PROVIDER_ENCRYPTION_KEY` encrypts tenants' payment and message keys. The production and staging deploys set it from a GitHub secret. Never change or remove that key: the saved keys could not be read again. If the value is missing (local or test machines), the app saves these keys as plain text and logs a warning.
- Dishonest staff inside a tenant. The order rules already limit this: a call rep can only confirm or cancel their own pending orders, commission is earned only when the order is delivered, and a return or cancel takes it back. A rep cannot mark an order delivered. The audit log records who changed what, with the row before and after. Keep these rules when you change orders, commission or payouts.

## Facts

- Login: JWT. Access token 15 minutes, refresh token 7 days, rotated, stored hashed. Passwords use bcrypt.
- Seven tenant roles with a resource/action permission grid. A person with several roles gets the union.
- Audit log: append-only, secrets removed, kept 400 days by default.
- Buyer IP and browser text are removed from finished orders after 90 days.
- `docs/development/SECURITY_GUIDE.md` is old. This file wins where they differ.
- Rate limits: there are several (login, signup, signed-in users, webhooks). The code in `backend/src/middleware/rateLimiter.ts` is the truth. An older line that says "100 requests per 15 minutes" covers one limit only.
