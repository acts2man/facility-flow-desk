-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.resident
  add column if not exists monthly_income_amount numeric,
  add column if not exists income_source text,
  add column if not exists income_verified_on date,
  add column if not exists income_notes text;

comment on column public.resident.monthly_income_amount is 'Resident''s actual verified monthly income (SSI/SSA/pension/etc). Used by collections to see ability to pay. Not used by any billing calculation.';
comment on column public.resident.income_source is 'Where the monthly income comes from: ssi, ssa, ssdi, pension, va, wages, family, other.';
comment on column public.resident.income_verified_on is 'Date the income amount was last verified against an award letter or bank deposit.';
comment on column public.resident.income_notes is 'Free-text context on the income (deductions, garnishments, split payee, etc).';

notify pgrst, 'reload schema';
