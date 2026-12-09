-- Structured Cash Out destinations. Legacy rows and their fields are untouched.
BEGIN;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS destination_entries jsonb;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.expenses'::regclass AND conname='expenses_destination_entries_array_v1') THEN
    ALTER TABLE public.expenses ADD CONSTRAINT expenses_destination_entries_array_v1 CHECK (
      CASE WHEN destination_entries IS NULL THEN true
           WHEN jsonb_typeof(destination_entries) = 'array' THEN jsonb_array_length(destination_entries) BETWEEN 1 AND 100
           ELSE false END
    );
  END IF;
END $$;
COMMENT ON COLUMN public.expenses.destination_entries IS 'Expense destinations in selection order (objects with id and name; manual destination uses null id). Older records use the legacy destination columns.';
NOTIFY pgrst, 'reload schema';
COMMIT;
