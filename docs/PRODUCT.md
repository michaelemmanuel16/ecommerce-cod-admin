# Product principles

Written 25 Dec 2026. The owner answered the open questions on the same day.

Use this file to make product decisions without asking. If a ticket and this file disagree, the ticket wins; say so in your report.

## What CodAdmin is

CodAdmin matches orders against cash against stock for a cash-on-delivery (COD) store. Each number has one definition.

Positioning: "See who holds your cash, and which orders really paid."

## Who it is for

- The first user is the owner's own store. Other sellers come after.
- The target buyer is a COD store owner who runs Meta ads and has phone reps, delivery agents or a delivery partner.
- The app is country-agnostic and English only. The currency follows the store's country.

## Who uses it

| Role | Main job |
|---|---|
| Owner (`super_admin`) | Targets, leaks, pay, the full picture |
| Admin | Runs the store day to day; settings are view-only |
| Manager | Runs the call centre and fulfilment |
| Sales rep | Calls the queue, records outcomes, sells upsells, sees earnings |
| Delivery agent | Delivers, holds stock, deposits cash |
| Accountant | Money records |
| Inventory manager | Stock |
| Platform admin | Manages all tenants; not a tenant role |

Delivery partners (3PL) have no login in this release.

## Rules that never bend

1. **Never lose or hide data.** Deletes are soft. Journal entries are never deleted; a void makes a reversal.
2. **Never block an order.** Not for a plan limit, and not for negative stock (raise a Finding).
3. **One writer for order status.** Only `transitionOrder` writes `Order.status`.
4. **Payment is not order status.** Payment moves use `PaymentStatus`.
5. **Revenue** is delivered order value, by delivery date. Never show "delivery rate" alone.
6. **Money** is stored in major units. The API sends money as strings with 2 decimals. Foreign amounts convert at that day's rate and keep the original amount.
7. **A failed load shows an error with "Try again".** Never show zeros in place of numbers you could not load.
8. **Computed numbers follow the formula**, not the sample in a mockup.
9. **AI suggestion cards never change data** in the first release.
10. A customer's "NO" reply does not cancel an order.

## How to decide

- Correct numbers come before new features.
- Keep every existing feature when you redesign a screen.
- The user is busy and on a phone or a small laptop. Prefer fewer steps.
- When two options are equal, pick the one that is easier to undo.

## Not in scope now

Multi-store, partner sync screens, Kanban, XP / levels / streaks, other languages.

## Decided

- Pricing (owner, 25 Dec 2026): Starter ₦15,000, Growth ₦30,000, Scale ₦65,000 each month, with a 7-day trial and no card. Any other amount in the app or the docs is old. Correct it when you touch that screen.
- Signup (owner, 25 Dec 2026): trial signup is in scope. A new user can sign up and get the 7-day trial.
- Market: not decided (owner, 21 Dec 2026). CodAdmin is not sold to outside customers yet. The company uses it for its own Ghana store. The prices above are the plan for a Nigeria start.
