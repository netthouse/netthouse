ALTER TABLE "x402_fee_split_settlements"
  ADD COLUMN "gas_cost_raw" numeric(78,0);
--> statement-breakpoint
CREATE INDEX "x402_fee_split_settlements_network_created_idx"
  ON "x402_fee_split_settlements" ("network", "created_at");
--> statement-breakpoint
ALTER TABLE "x402_fee_split_settlements"
  ADD CONSTRAINT "x402_fee_split_settlements_gas_cost_check"
  CHECK ("gas_cost_raw" IS NULL OR "gas_cost_raw" >= 0);
