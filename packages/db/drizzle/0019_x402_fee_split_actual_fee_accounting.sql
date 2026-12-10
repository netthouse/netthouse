ALTER TABLE "x402_fee_split_settlements"
  ADD COLUMN "total_fee_reserve_raw" numeric(78,0);
--> statement-breakpoint
ALTER TABLE "x402_fee_split_settlements"
  ADD COLUMN "actual_l2_fee_raw" numeric(78,0),
  ADD COLUMN "actual_l1_fee_raw" numeric(78,0),
  ADD COLUMN "actual_operator_fee_raw" numeric(78,0),
  ADD COLUMN "actual_total_fee_raw" numeric(78,0);
--> statement-breakpoint
ALTER TABLE "x402_fee_split_settlements"
  ADD CONSTRAINT "x402_fee_split_settlements_total_fee_reserve_check"
  CHECK ("total_fee_reserve_raw" IS NULL OR "total_fee_reserve_raw" > 0);
--> statement-breakpoint
ALTER TABLE "x402_fee_split_settlements"
  ADD CONSTRAINT "x402_fee_split_settlements_actual_fee_components_check"
  CHECK (
    ("actual_l2_fee_raw" IS NULL AND "actual_l1_fee_raw" IS NULL AND
     "actual_operator_fee_raw" IS NULL AND "actual_total_fee_raw" IS NULL)
    OR
    ("actual_l2_fee_raw" IS NOT NULL AND "actual_l1_fee_raw" IS NOT NULL AND
     "actual_operator_fee_raw" IS NOT NULL AND "actual_total_fee_raw" IS NOT NULL AND
     "actual_l2_fee_raw" > 0 AND "actual_l1_fee_raw" >= 0 AND
     "actual_operator_fee_raw" >= 0 AND "actual_total_fee_raw" > 0 AND
     "actual_total_fee_raw" = "actual_l2_fee_raw" + "actual_l1_fee_raw" + "actual_operator_fee_raw")
  );
