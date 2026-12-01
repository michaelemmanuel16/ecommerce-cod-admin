-- Agent deposit slips are stored in R2 (https://...) when R2 is on.
-- The original check only allowed /uploads/ paths, so R2 links failed with a 500.
-- The app check isUploadedFileUrl stays the strict guard.
ALTER TABLE "agent_deposits" DROP CONSTRAINT IF EXISTS "valid_receipt_url";
ALTER TABLE "agent_deposits" ADD CONSTRAINT "valid_receipt_url" CHECK (receipt_url IS NULL OR receipt_url ~ '^/uploads/' OR receipt_url ~ '^https://');
