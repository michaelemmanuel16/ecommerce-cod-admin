-- AlterTable
ALTER TABLE "findings" ADD COLUMN     "settlement_id" INTEGER;

-- AlterTable
ALTER TABLE "partner_settlement_lines" ADD COLUMN     "booked_fee" DECIMAL(19,4);

-- CreateIndex
CREATE INDEX "findings_settlement_id_idx" ON "findings"("settlement_id");

-- AddForeignKey
ALTER TABLE "findings" ADD CONSTRAINT "findings_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "partner_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
