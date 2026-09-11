-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- MC Long-Term: SBAs do not expire. Start date only.
UPDATE billing_profile bp
SET authorization_exp_date = NULL, updated_at = now()
FROM payer_alias pa
WHERE pa.id = bp.payer_alias_id
  AND pa.canonical = 'mastercare_long_term'
  AND bp.authorization_exp_date IS NOT NULL;

-- Private Pay / Charity: no authorization concept
UPDATE billing_profile bp
SET authorization_start_date = NULL, authorization_exp_date = NULL, updated_at = now()
FROM payer_alias pa
WHERE pa.id = bp.payer_alias_id
  AND pa.canonical IN ('private_pay','private_pay_full_private_pay','charity_subsidy')
  AND (bp.authorization_start_date IS NOT NULL OR bp.authorization_exp_date IS NOT NULL);

-- Kill the annual-renewal assumption on both MasterCare aliases
UPDATE payer_alias
SET auto_renewal_required = false, renewal_period_months = NULL, updated_at = now()
WHERE canonical IN ('mastercare_long_term','mastercare_recuperative');

-- Payers with real authorization windows
UPDATE payer_alias
SET authorization_required = true, updated_at = now()
WHERE canonical IN ('ils','asc','calaim','alta');

NOTIFY pgrst, 'reload schema';
