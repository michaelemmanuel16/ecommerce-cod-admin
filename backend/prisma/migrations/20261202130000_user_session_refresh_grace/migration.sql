-- The token the last refresh replaced, and when: a retry with it still works for a short time (lost response).
-- Two new nullable columns and an index. No existing row changes.
ALTER TABLE "user_sessions" ADD COLUMN "prev_token_hash" TEXT;
ALTER TABLE "user_sessions" ADD COLUMN "rotated_at" TIMESTAMP(3);
CREATE INDEX "user_sessions_prev_token_hash_idx" ON "user_sessions"("prev_token_hash");
