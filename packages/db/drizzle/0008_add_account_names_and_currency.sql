ALTER TABLE "accounts"
  ALTER COLUMN "currency" TYPE varchar(10),
  ADD COLUMN IF NOT EXISTS "name" varchar(200);
