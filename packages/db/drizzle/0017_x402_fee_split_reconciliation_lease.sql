CREATE TABLE "x402_fee_split_reconciliation_leases" (
	"lease_key" varchar(32) PRIMARY KEY NOT NULL,
	"owner_token" uuid NOT NULL,
	"lease_expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_fee_split_reconciliation_leases_singleton_key_check" CHECK ("x402_fee_split_reconciliation_leases"."lease_key" = 'global')
);
