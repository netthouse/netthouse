CREATE TABLE "subscription_payment_attempt_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attempt_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"provider_payment_id" varchar(255) NOT NULL,
	"parent_payment_id" varchar(255),
	"status" varchar(50) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscription_payment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" varchar(50) NOT NULL,
	"tier" varchar(50) NOT NULL,
	"provider_order_id" varchar(255) NOT NULL,
	"provider_invoice_id" varchar(255),
	"provider_payment_id" varchar(255),
	"currency" varchar(10),
	"pay_currency" varchar(30),
	"amount" numeric(18, 6),
	"status" varchar(50) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "period_source_attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "subscription_payment_attempt_payments" ADD CONSTRAINT "subscription_payment_attempt_payments_attempt_id_subscription_payment_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."subscription_payment_attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_payment_attempt_payments_provider_payment_unique" ON "subscription_payment_attempt_payments" USING btree ("provider","provider_payment_id");--> statement-breakpoint
CREATE INDEX "subscription_payment_attempt_payments_attempt_created_idx" ON "subscription_payment_attempt_payments" USING btree ("attempt_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_payment_attempts_provider_order_unique" ON "subscription_payment_attempts" USING btree ("provider","provider_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_payment_attempts_provider_invoice_unique" ON "subscription_payment_attempts" USING btree ("provider","provider_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_payment_attempts_provider_payment_unique" ON "subscription_payment_attempts" USING btree ("provider","provider_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_payment_attempts_org_id_id_unique" ON "subscription_payment_attempts" USING btree ("org_id","id");--> statement-breakpoint
CREATE INDEX "subscription_payment_attempts_org_created_idx" ON "subscription_payment_attempts" USING btree ("org_id","created_at");--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_period_source_attempt_org_fk" FOREIGN KEY ("org_id","period_source_attempt_id") REFERENCES "public"."subscription_payment_attempts"("org_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- Preserve only values established by the legacy row and the historical fixed checkout configuration.
-- The old provider_payment_id is intentionally not copied: it represented invoice IDs before IPN
-- and payment IDs after IPN, so its namespace cannot be inferred safely.
INSERT INTO "subscription_payment_attempts" (
  "org_id",
  "provider",
  "tier",
  "provider_order_id",
  "currency",
  "pay_currency",
  "amount",
  "status",
  "created_at",
  "updated_at"
)
SELECT
  s."org_id",
  'nowpayments',
  split_part(s."provider_order_id", ':', 3),
  s."provider_order_id",
  s."currency",
  'usdcbase',
  s."amount",
  CASE
    WHEN s."status" = 'active' THEN 'finished'
    WHEN s."status" IN ('pending', 'failed', 'refunded', 'expired') THEN s."status"
    ELSE 'pending'
  END,
  s."created_at",
  s."updated_at"
FROM "subscriptions" AS s
WHERE s."provider" = 'nowpayments'
  AND s."provider_order_id" LIKE 'netthouse:%'
  AND split_part(s."provider_order_id", ':', 3) IN ('pro', 'enterprise')
ON CONFLICT ("provider", "provider_order_id") DO NOTHING;
--> statement-breakpoint
-- Link the current period only where the active, unexpired subscription and a unique
-- backfilled finished order agree on tenant, order and tier. Null/expired periods stay unlinked.
UPDATE "subscriptions" AS s
SET "period_source_attempt_id" = a."id"
FROM "subscription_payment_attempts" AS a
WHERE s."provider" = 'nowpayments'
  AND s."status" = 'active'
  AND s."tier" IN ('pro', 'enterprise')
  AND s."current_period_end" IS NOT NULL
  AND s."current_period_end" > CURRENT_TIMESTAMP
  AND s."currency" = 'USD'
  AND s."amount" IS NOT NULL
  AND a."provider" = 'nowpayments'
  AND a."status" = 'finished'
  AND a."org_id" = s."org_id"
  AND a."provider_order_id" = s."provider_order_id"
  AND a."tier" = s."tier";
