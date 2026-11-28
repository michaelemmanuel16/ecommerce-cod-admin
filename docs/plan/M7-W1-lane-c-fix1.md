# M7 wave 1, lane C, fix round 1 (T07)

Read `docs/plan/M7-agy-rules.md` first. Fix the items below in ONE new commit on `m7/lane-c`:
`fix: rep customer create review fixes (COD-64, M7-T07)`. Do not amend d238e484.

1. **Scope leak on duplicate phone.** Today `POST /api/customers` returns the full existing customer to anyone.
   - If the requester can open that customer (same rule as `scopeWhere` / admin roles): 200 `{ duplicate: true, customer }`.
   - If the requester cannot open it: keep the OLD behaviour, 409 `PHONE_BELONGS_TO_OTHER_CUSTOMER`, message `This number belongs to <name>`, no `customerId`.
   - Restore the old test "the 409 carries the customer id only when the requester can open that customer", adapted: rep1 + Abena = 409 name only; rep1 + Kofi = 200 duplicate with record; manager + Abena = 200 duplicate with record.
2. **Frontend must handle the 200 duplicate.** `frontend/src/pages/customers/CustomerModal.tsx` today calls `onSaved` on any 2xx, so a duplicate looks like a new customer.
   - `customersService.createCustomer` returns the `duplicate` flag too (check `frontend/src/services/customers.service.ts`).
   - When `duplicate` is true, do NOT call `onSaved`. Show the existing clash UI (`setClash`) with the message `This number belongs to <name>` and the customer id, so the user can open that customer.
   - Add a vitest case for this in the existing CustomerModal test file (or create one next to the other customer page tests).
3. **One phone rule, in the validators.** Remove the letter checks you added inside `customerService.createCustomer`, `customerService.updateCustomer` and `orderService.createOrder`. The customer validators already reject letters. Add the letter rule to `createOrderValidation` `customerPhone` in `backend/src/utils/validators.ts` instead (400 with "Phone number can only have digits, spaces, + and dashes"). Keep the tests that prove letters give 400.
4. **Dead branch.** In `orderService.createOrder`, remove the `data.createdById && !data.requester` user lookup. The only caller always passes `requester`. Keep `customerRepId = data.requester.id` for a sales_rep.

Checks (all must pass, report counts): prisma generate, backend tsc, lint, test:unit --forceExit, integration `customersApi.test.ts` and `m7RepOrderCustomerCreation.test.ts` with --runInBand --forceExit on `ecommerce_cod_test_c`; frontend tsc, lint, vitest for the customer tests you touched.

End with the DIGEST block.
