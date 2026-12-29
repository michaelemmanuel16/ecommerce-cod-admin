-- Approved pricing plan (owner, 5 Dec 2026; prices confirmed 25 Dec 2026).
--   Starter ₦15,000 (1,500 orders, 5 staff), Growth ₦30,000 (5,000 orders, 15 staff),
--   Scale ₦65,000 (20,000 orders, unlimited staff). Enterprise and Free do not change.
-- The plans table holds only these two limits. Limits are shown, never enforced: an order is never blocked.
--
-- paystack_plan_code: Paystack charges the amount stored on its own plan, not the amount we send. A code made for the
-- old price would charge the old price, so the code is cleared when the price changes. Billing then shows "Billing is
-- being set up" until the code of the new Paystack plan is saved. Running this again keeps a code saved later.
--
-- `features` is not read by the app, so existing rows keep theirs.

INSERT INTO "plans" ("id","name","display_name","max_orders","max_users","price_ghs","price_ngn","paystack_plan_code","features","is_active")
VALUES
  (gen_random_uuid()::text, 'starter', 'Starter', 1500,  5,    0, 15000, NULL, '{"analytics":true,"api_access":false,"custom_webhooks":true,"priority_support":false}'::jsonb, true),
  (gen_random_uuid()::text, 'growth',  'Growth',  5000,  15,   0, 30000, NULL, '{"analytics":true,"api_access":false,"custom_webhooks":true,"priority_support":false}'::jsonb, true),
  (gen_random_uuid()::text, 'scale',   'Scale',   20000, NULL, 0, 65000, NULL, '{"analytics":true,"api_access":true,"custom_webhooks":true,"priority_support":true}'::jsonb, true)
ON CONFLICT ("name") DO UPDATE SET
  "display_name" = EXCLUDED."display_name",
  "max_orders" = EXCLUDED."max_orders",
  "max_users" = EXCLUDED."max_users",
  "price_ghs" = EXCLUDED."price_ghs",
  "price_ngn" = EXCLUDED."price_ngn",
  "paystack_plan_code" = CASE
    WHEN "plans"."price_ngn" IS DISTINCT FROM EXCLUDED."price_ngn" THEN NULL
    ELSE "plans"."paystack_plan_code"
  END,
  "is_active" = true;
