CREATE TABLE "x402_commission_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tx_hash" varchar(66) NOT NULL,
	"org_id" uuid NOT NULL,
	"seller_address" varchar(42) NOT NULL,
	"fee_address" varchar(42) NOT NULL,
	"amount_raw" numeric(78, 0) NOT NULL,
	"payment_ids" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "x402_commission_settlements_tx_hash_unique" ON "x402_commission_settlements" USING btree ("tx_hash");
--> statement-breakpoint
CREATE INDEX "x402_commission_settlements_org_created_idx" ON "x402_commission_settlements" USING btree ("org_id","created_at");
