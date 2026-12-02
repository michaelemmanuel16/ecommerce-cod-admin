-- No column default may start a store as Ghana. Every create path now passes the store's own currency / time zone.
-- Only the DEFAULT is dropped. No existing row changes, so a store that already has GHS / Africa/Accra keeps it.
ALTER TABLE "tenants" ALTER COLUMN "currency" DROP DEFAULT;
ALTER TABLE "system_config" ALTER COLUMN "time_zone" DROP DEFAULT;
ALTER TABLE "checkout_forms" ALTER COLUMN "currency" DROP DEFAULT;
