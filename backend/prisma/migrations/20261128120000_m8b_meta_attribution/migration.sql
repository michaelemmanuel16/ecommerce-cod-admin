-- CreateEnum
CREATE TYPE "AttributionQuality" AS ENUM ('full', 'phone_only', 'none');

-- CreateEnum
CREATE TYPE "MetaCapiEventName" AS ENUM ('OrderConfirmed', 'OrderDelivered');

-- CreateEnum
CREATE TYPE "MetaCapiEventStatus" AS ENUM ('pending', 'sent', 'failed', 'skipped_too_old', 'skipped_no_config', 'skipped_deleted');

-- AlterTable
ALTER TABLE "meta_ad_accounts" ADD COLUMN     "confirmed_conversion_id" TEXT,
ADD COLUMN     "delivered_conversion_id" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "attribution_quality" "AttributionQuality",
ADD COLUMN     "client_ip" TEXT,
ADD COLUMN     "client_user_agent" TEXT,
ADD COLUMN     "event_source_url" TEXT,
ADD COLUMN     "meta_ad_id" TEXT,
ADD COLUMN     "meta_adset_id" TEXT,
ADD COLUMN     "meta_campaign_id" TEXT,
ADD COLUMN     "utm_campaign" TEXT,
ADD COLUMN     "utm_content" TEXT,
ADD COLUMN     "utm_medium" TEXT,
ADD COLUMN     "utm_source" TEXT,
ADD COLUMN     "utm_term" TEXT,
ADD COLUMN     "webhook_config_id" INTEGER;

-- AlterTable
ALTER TABLE "pending_checkouts" ADD COLUMN     "attribution" JSONB;

-- AlterTable
ALTER TABLE "webhook_configs" ADD COLUMN     "tracking_form_id" INTEGER;

-- CreateTable
CREATE TABLE "meta_capi_events" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "event_name" "MetaCapiEventName" NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_time" TIMESTAMP(3) NOT NULL,
    "status" "MetaCapiEventStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "last_error" TEXT,
    "fbtrace_id" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "tenant_id" TEXT NOT NULL,

    CONSTRAINT "meta_capi_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_ad_spend_days" (
    "id" SERIAL NOT NULL,
    "ad_account_id" INTEGER NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "campaign_name" TEXT NOT NULL,
    "adset_id" TEXT NOT NULL,
    "adset_name" TEXT NOT NULL,
    "ad_id" TEXT NOT NULL,
    "ad_name" TEXT NOT NULL,
    "ad_status" TEXT,
    "date" DATE NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "spend" DECIMAL(19,4) NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "link_clicks" INTEGER NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "meta_confirmed" INTEGER NOT NULL DEFAULT 0,
    "meta_delivered" INTEGER NOT NULL DEFAULT 0,
    "pulled_at" TIMESTAMP(3) NOT NULL,
    "tenant_id" TEXT NOT NULL,

    CONSTRAINT "meta_ad_spend_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meta_capi_events_event_id_key" ON "meta_capi_events"("event_id");

-- CreateIndex
CREATE INDEX "meta_capi_events_status_event_time_idx" ON "meta_capi_events"("status", "event_time");

-- CreateIndex
CREATE INDEX "meta_capi_events_tenant_id_idx" ON "meta_capi_events"("tenant_id");

-- CreateIndex
CREATE INDEX "meta_capi_events_order_id_idx" ON "meta_capi_events"("order_id");

-- CreateIndex
CREATE INDEX "meta_ad_spend_days_tenant_id_date_idx" ON "meta_ad_spend_days"("tenant_id", "date");

-- CreateIndex
CREATE INDEX "meta_ad_spend_days_tenant_id_campaign_id_idx" ON "meta_ad_spend_days"("tenant_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_ad_spend_days_ad_account_id_ad_id_date_key" ON "meta_ad_spend_days"("ad_account_id", "ad_id", "date");

-- CreateIndex
CREATE INDEX "orders_tenant_id_meta_ad_id_idx" ON "orders"("tenant_id", "meta_ad_id");

-- CreateIndex
CREATE INDEX "orders_webhook_config_id_idx" ON "orders"("webhook_config_id");

-- CreateIndex
CREATE INDEX "webhook_configs_tracking_form_id_idx" ON "webhook_configs"("tracking_form_id");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_webhook_config_id_fkey" FOREIGN KEY ("webhook_config_id") REFERENCES "webhook_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_configs" ADD CONSTRAINT "webhook_configs_tracking_form_id_fkey" FOREIGN KEY ("tracking_form_id") REFERENCES "checkout_forms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meta_capi_events" ADD CONSTRAINT "meta_capi_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "meta_capi_events" ADD CONSTRAINT "meta_capi_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meta_ad_spend_days" ADD CONSTRAINT "meta_ad_spend_days_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "meta_ad_spend_days" ADD CONSTRAINT "meta_ad_spend_days_ad_account_id_fkey" FOREIGN KEY ("ad_account_id") REFERENCES "meta_ad_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

