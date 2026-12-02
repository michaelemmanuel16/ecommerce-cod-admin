-- CreateEnum
CREATE TYPE "AiActionStatus" AS ENUM ('proposed', 'confirmed', 'done', 'rejected', 'expired', 'failed');

-- AlterTable
ALTER TABLE "roles" ADD COLUMN     "confirm_free_tools" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "ai_actions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "preview" JSONB NOT NULL,
    "stale_key" JSONB NOT NULL,
    "status" "AiActionStatus" NOT NULL DEFAULT 'proposed',
    "proposer_id" INTEGER NOT NULL,
    "key_id" TEXT,
    "role_id" INTEGER,
    "channel" "AuditChannel" NOT NULL,
    "confirmer_id" INTEGER,
    "confirm_channel" "AuditChannel",
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "ai_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_actions_tenant_id_status_created_at_idx" ON "ai_actions"("tenant_id", "status", "created_at");

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_ai_action_id_fkey" FOREIGN KEY ("ai_action_id") REFERENCES "ai_actions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_actions" ADD CONSTRAINT "ai_actions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- Backfill (OV5): the no-confirm defaults of the roles every tenant already has. Switch keys of ROLE_TOOLS (OV4).
-- Legacy MCP keeps orders_update_status running at once (R6); Call rep runs comment_add and reminder_create at once.
UPDATE "roles" SET "confirm_free_tools" = ARRAY['update_order_status']::TEXT[]
WHERE "is_system" = true AND "name" = 'Legacy MCP (14 tools)';

UPDATE "roles" SET "confirm_free_tools" = ARRAY['comment_add', 'reminder_create']::TEXT[]
WHERE "is_system" = false AND "name" = 'Call rep' AND "preset_role" = 'sales_rep';
