CREATE TABLE "x402_facilitator_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"key_hash" varchar(64) NOT NULL,
	"environment" varchar(8) NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"daily_gas_limit_raw" numeric(78, 0),
	"request_limit_per_minute" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_credentials_environment_check" CHECK ("x402_facilitator_credentials"."environment" in ('test', 'live')),
	CONSTRAINT "x402_facilitator_credentials_scopes_array_check" CHECK (jsonb_typeof("x402_facilitator_credentials"."scopes") = 'array'),
	CONSTRAINT "x402_facilitator_credentials_gas_limit_check" CHECK ("x402_facilitator_credentials"."daily_gas_limit_raw" is null or "x402_facilitator_credentials"."daily_gas_limit_raw" > 0),
	CONSTRAINT "x402_facilitator_credentials_request_limit_check" CHECK ("x402_facilitator_credentials"."request_limit_per_minute" is null or "x402_facilitator_credentials"."request_limit_per_minute" > 0)
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_gas_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" varchar(20) NOT NULL,
	"scope_key" varchar(128) NOT NULL,
	"usage_day" varchar(10) NOT NULL,
	"reserved_gas_raw" numeric(78, 0) DEFAULT '0' NOT NULL,
	"committed_gas_raw" numeric(78, 0) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_gas_usage_scope_type_check" CHECK ("x402_facilitator_gas_usage"."scope_type" in ('credential', 'organization', 'global', 'network')),
	CONSTRAINT "x402_facilitator_gas_usage_nonnegative_check" CHECK ("x402_facilitator_gas_usage"."reserved_gas_raw" >= 0 and "x402_facilitator_gas_usage"."committed_gas_raw" >= 0)
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_global_controls" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"daily_gas_limit_raw" numeric(78, 0),
	"is_enabled" boolean DEFAULT false NOT NULL,
	"emergency_stop" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_global_controls_singleton_check" CHECK ("x402_facilitator_global_controls"."id" = 1),
	CONSTRAINT "x402_facilitator_global_controls_gas_limit_check" CHECK ("x402_facilitator_global_controls"."daily_gas_limit_raw" is null or "x402_facilitator_global_controls"."daily_gas_limit_raw" > 0)
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_network_controls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment" varchar(8) NOT NULL,
	"network" varchar(80) NOT NULL,
	"wallet_address" varchar(42) NOT NULL,
	"daily_gas_limit_raw" numeric(78, 0),
	"gas_reservation_buffer_bps" integer,
	"is_enabled" boolean DEFAULT false NOT NULL,
	"emergency_stop" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_network_controls_environment_check" CHECK ("x402_facilitator_network_controls"."environment" in ('test', 'live')),
	CONSTRAINT "x402_facilitator_network_controls_wallet_address_check" CHECK ("x402_facilitator_network_controls"."wallet_address" ~ '^0x[a-fA-F0-9]{40}$'),
	CONSTRAINT "x402_facilitator_network_controls_gas_limit_check" CHECK ("x402_facilitator_network_controls"."daily_gas_limit_raw" is null or "x402_facilitator_network_controls"."daily_gas_limit_raw" > 0),
	CONSTRAINT "x402_facilitator_network_controls_gas_buffer_check" CHECK ("x402_facilitator_network_controls"."gas_reservation_buffer_bps" is null or "x402_facilitator_network_controls"."gas_reservation_buffer_bps" >= 0)
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_org_limits" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"daily_gas_limit_raw" numeric(78, 0),
	"is_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_org_limits_gas_limit_check" CHECK ("x402_facilitator_org_limits"."daily_gas_limit_raw" is null or "x402_facilitator_org_limits"."daily_gas_limit_raw" > 0)
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_request_quotas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"credential_id" uuid NOT NULL,
	"operation" varchar(10) NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"request_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_request_quotas_operation_check" CHECK ("x402_facilitator_request_quotas"."operation" in ('verify', 'settle', 'status')),
	CONSTRAINT "x402_facilitator_request_quotas_count_check" CHECK ("x402_facilitator_request_quotas"."request_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"method" varchar(10) DEFAULT 'GET' NOT NULL,
	"url" varchar(2048) NOT NULL,
	"scheme" varchar(32) DEFAULT 'exact' NOT NULL,
	"network" varchar(80) NOT NULL,
	"asset" varchar(42) NOT NULL,
	"amount_raw" numeric(78, 0) NOT NULL,
	"pay_to" varchar(42) NOT NULL,
	"max_timeout_seconds" integer NOT NULL,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x402_facilitator_resources_method_check" CHECK ("x402_facilitator_resources"."method" = 'GET'),
	CONSTRAINT "x402_facilitator_resources_scheme_check" CHECK ("x402_facilitator_resources"."scheme" = 'exact'),
	CONSTRAINT "x402_facilitator_resources_amount_check" CHECK ("x402_facilitator_resources"."amount_raw" > 0),
	CONSTRAINT "x402_facilitator_resources_timeout_check" CHECK ("x402_facilitator_resources"."max_timeout_seconds" between 1 and 300),
	CONSTRAINT "x402_facilitator_resources_extra_object_check" CHECK (jsonb_typeof("x402_facilitator_resources"."extra") = 'object')
);
--> statement-breakpoint
CREATE TABLE "x402_facilitator_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"environment" varchar(8) NOT NULL,
	"network" varchar(80) NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"amount_raw" numeric(78, 0) NOT NULL,
	"estimated_gas_raw" numeric(78, 0) NOT NULL,
	"budget_reservation_raw" numeric(78, 0) NOT NULL,
	"gas_budget_day" varchar(10) NOT NULL,
	"actual_gas_raw" numeric(78, 0),
	"gas_budget_state" varchar(12) DEFAULT 'reserved' NOT NULL,
	"transaction_hash" varchar(132),
	"payer_address" varchar(128),
	"result" jsonb,
	"safe_error_code" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "x402_facilitator_settlements_environment_check" CHECK ("x402_facilitator_settlements"."environment" in ('test', 'live')),
	CONSTRAINT "x402_facilitator_settlements_status_check" CHECK ("x402_facilitator_settlements"."status" in ('pending', 'submitted', 'confirmed', 'failed', 'unknown')),
	CONSTRAINT "x402_facilitator_settlements_gas_state_check" CHECK ("x402_facilitator_settlements"."gas_budget_state" in ('reserved', 'consumed', 'released')),
	CONSTRAINT "x402_facilitator_settlements_nonnegative_amounts_check" CHECK ("x402_facilitator_settlements"."amount_raw" > 0 and "x402_facilitator_settlements"."estimated_gas_raw" > 0 and ("x402_facilitator_settlements"."actual_gas_raw" is null or "x402_facilitator_settlements"."actual_gas_raw" >= 0))
);
--> statement-breakpoint
ALTER TABLE "x402_facilitator_credentials" ADD CONSTRAINT "x402_facilitator_credentials_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "x402_facilitator_org_limits" ADD CONSTRAINT "x402_facilitator_org_limits_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "x402_facilitator_request_quotas" ADD CONSTRAINT "x402_facilitator_request_quotas_credential_id_x402_facilitator_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."x402_facilitator_credentials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "x402_facilitator_resources" ADD CONSTRAINT "x402_facilitator_resources_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "x402_facilitator_credentials_key_hash_unique" ON "x402_facilitator_credentials" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "x402_facilitator_credentials_org_active_idx" ON "x402_facilitator_credentials" USING btree ("org_id","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "x402_facilitator_gas_usage_scope_day_unique" ON "x402_facilitator_gas_usage" USING btree ("scope_type","scope_key","usage_day");--> statement-breakpoint
CREATE INDEX "x402_facilitator_gas_usage_day_idx" ON "x402_facilitator_gas_usage" USING btree ("usage_day");--> statement-breakpoint
CREATE UNIQUE INDEX "x402_facilitator_network_controls_environment_network_unique" ON "x402_facilitator_network_controls" USING btree ("environment","network");--> statement-breakpoint
CREATE UNIQUE INDEX "x402_facilitator_request_quotas_window_unique" ON "x402_facilitator_request_quotas" USING btree ("credential_id","operation","window_start");--> statement-breakpoint
CREATE INDEX "x402_facilitator_request_quotas_window_start_idx" ON "x402_facilitator_request_quotas" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "x402_facilitator_resources_org_method_idx" ON "x402_facilitator_resources" USING btree ("org_id","method");--> statement-breakpoint
CREATE INDEX "x402_facilitator_resources_org_active_idx" ON "x402_facilitator_resources" USING btree ("org_id","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "x402_facilitator_settlements_fingerprint_unique" ON "x402_facilitator_settlements" USING btree ("fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "x402_facilitator_settlements_tx_hash_unique" ON "x402_facilitator_settlements" USING btree ("transaction_hash") WHERE "x402_facilitator_settlements"."transaction_hash" is not null;--> statement-breakpoint
CREATE INDEX "x402_facilitator_settlements_org_created_idx" ON "x402_facilitator_settlements" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "x402_facilitator_settlements_status_updated_idx" ON "x402_facilitator_settlements" USING btree ("status","updated_at");
--> statement-breakpoint
-- Install the global control row in a fail-closed state. No live gas limits or wallets are configured.
INSERT INTO "x402_facilitator_global_controls" ("id", "daily_gas_limit_raw", "is_enabled", "emergency_stop")
VALUES (1, NULL, FALSE, TRUE)
ON CONFLICT ("id") DO NOTHING;
