-- M12-T15: the "Update order status" switch is split. Order edits get their own switch, edit_orders (ROLE_TOOLS).
-- A role that stored update_order_status in `tools` keeps what it could do: add edit_orders. Data only.
-- (The grid in `permissions` is the store the switches are read from; a role that had the old switch already has both cells orders:update and orders:update_status, so it reads both switches on.)
UPDATE "roles" SET "tools" = "tools" || '["edit_orders"]'::jsonb
WHERE jsonb_typeof("tools") = 'array'
  AND "tools" @> '["update_order_status"]'::jsonb
  AND NOT ("tools" @> '["edit_orders"]'::jsonb);
