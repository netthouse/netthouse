CREATE TABLE IF NOT EXISTS "x402_payment_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid,
  "payment_id" uuid,
  "attempt_id" uuid NOT NULL,
  "request_id" varchar(100),
  "event_type" varchar(100) NOT NULL,
  "severity" varchar(20) DEFAULT 'info' NOT NULL,
  "network" varchar(50) DEFAULT 'base-sepolia' NOT NULL,
  "resource" varchar(500) NOT NULL,
  "http_method" varchar(10) DEFAULT 'GET' NOT NULL,
  "amount_raw" numeric(78, 0),
  "payer_address" varchar(42),
  "pay_to_address" varchar(42),
  "tx_hash" varchar(66),
  "http_status" integer,
  "safe_error_code" varchar(100),
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "x402_payment_events"
    ADD CONSTRAINT "x402_payment_events_org_id_organizations_id_fk"
    FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "x402_payment_events"
    ADD CONSTRAINT "x402_payment_events_payment_id_x402_payments_id_fk"
    FOREIGN KEY ("payment_id") REFERENCES "public"."x402_payments"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "x402_events_org_created_idx"
  ON "x402_payment_events" ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "x402_events_attempt_created_idx"
  ON "x402_payment_events" ("attempt_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "x402_events_network_hash_idx"
  ON "x402_payment_events" ("network", "tx_hash");
