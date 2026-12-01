DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.subscriptions'::regclass
      AND conname = 'subscriptions_org_id_unique'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM public.subscriptions
      GROUP BY org_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'Cannot add subscriptions_org_id_unique: duplicate org_id rows exist';
    END IF;

    ALTER TABLE public.subscriptions
      ADD CONSTRAINT "subscriptions_org_id_unique" UNIQUE ("org_id");
  END IF;
END $$;
