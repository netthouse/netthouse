CREATE TABLE "x402_fee_split_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"reservation_token" uuid NOT NULL,
	"status" varchar(16) DEFAULT 'reserved' NOT NULL,
	"network" varchar(80) NOT NULL,
	"quote_id" varchar(66) NOT NULL,
	"payer_address" varchar(42) NOT NULL,
	"seller_address" varchar(42) NOT NULL,
	"fee_recipient_address" varchar(42) NOT NULL,
	"token_address" varchar(42) NOT NULL,
	"splitter_address" varchar(42) NOT NULL,
	"gross_raw" numeric(78, 0) NOT NULL,
	"fee_bps" integer NOT NULL,
	"resource_hash" varchar(66) NOT NULL,
	"policy_hash" varchar(66) NOT NULL,
	"transaction_hash" varchar(66),
	"receipt_block_number" numeric(78, 0),
	"receipt_block_hash" varchar(66),
	"result" jsonb,
	"safe_error_code" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "x402_fee_split_settlements_status_check" CHECK ("x402_fee_split_settlements"."status" in ('reserved', 'submitted', 'confirmed', 'failed', 'unknown')),
	CONSTRAINT "x402_fee_split_settlements_fingerprint_check" CHECK ("x402_fee_split_settlements"."fingerprint" ~ '^[a-fA-F0-9]{64}$' and "x402_fee_split_settlements"."request_hash" ~ '^[a-fA-F0-9]{64}$'),
	CONSTRAINT "x402_fee_split_settlements_address_check" CHECK ("x402_fee_split_settlements"."payer_address" ~ '^0x[a-fA-F0-9]{40}$' and "x402_fee_split_settlements"."seller_address" ~ '^0x[a-fA-F0-9]{40}$' and "x402_fee_split_settlements"."fee_recipient_address" ~ '^0x[a-fA-F0-9]{40}$' and "x402_fee_split_settlements"."token_address" ~ '^0x[a-fA-F0-9]{40}$' and "x402_fee_split_settlements"."splitter_address" ~ '^0x[a-fA-F0-9]{40}$'),
	CONSTRAINT "x402_fee_split_settlements_hash_check" CHECK ("x402_fee_split_settlements"."quote_id" ~ '^0x[a-fA-F0-9]{64}$' and "x402_fee_split_settlements"."resource_hash" ~ '^0x[a-fA-F0-9]{64}$' and "x402_fee_split_settlements"."policy_hash" ~ '^0x[a-fA-F0-9]{64}$' and ("x402_fee_split_settlements"."transaction_hash" is null or "x402_fee_split_settlements"."transaction_hash" ~ '^0x[a-fA-F0-9]{64}$')),
	CONSTRAINT "x402_fee_split_settlements_amount_check" CHECK ("x402_fee_split_settlements"."gross_raw" > 0 and "x402_fee_split_settlements"."fee_bps" between 0 and 10000),
	CONSTRAINT "x402_fee_split_settlements_receipt_check" CHECK (("x402_fee_split_settlements"."receipt_block_number" is null or "x402_fee_split_settlements"."receipt_block_number" >= 0) and ("x402_fee_split_settlements"."receipt_block_hash" is null or "x402_fee_split_settlements"."receipt_block_hash" ~ '^0x[a-fA-F0-9]{64}$'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "x402_fee_split_settlements_fingerprint_unique" ON "x402_fee_split_settlements" USING btree ("fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "x402_fee_split_settlements_tx_hash_unique" ON "x402_fee_split_settlements" USING btree ("transaction_hash") WHERE "x402_fee_split_settlements"."transaction_hash" is not null;--> statement-breakpoint
CREATE INDEX "x402_fee_split_settlements_status_updated_idx" ON "x402_fee_split_settlements" USING btree ("status","updated_at");