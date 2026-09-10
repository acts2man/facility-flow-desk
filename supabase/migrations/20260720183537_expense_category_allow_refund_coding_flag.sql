-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- 1) additive flag, defaults false so nothing else changes
ALTER TABLE public.expense_category
  ADD COLUMN IF NOT EXISTS allow_refund_coding boolean NOT NULL DEFAULT false;

-- 2) turn it on only for the contra-revenue refund/allowance account
UPDATE public.expense_category
  SET allow_refund_coding = true
  WHERE code = '970';
