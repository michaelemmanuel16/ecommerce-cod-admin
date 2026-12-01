-- Per-product switch: refuse public checkout orders when available stock is 0 or less. Off by default.
ALTER TABLE "products" ADD COLUMN "stop_at_zero_stock" BOOLEAN NOT NULL DEFAULT false;
