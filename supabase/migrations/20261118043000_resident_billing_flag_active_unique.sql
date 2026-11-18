-- resident_billing_flag: allow one DISMISSED row beside one ACTIVE row for the
-- same resident and flag.
--
-- Before: UNIQUE (resident_id, billing_flag_id), so a dismissed row (kept as
-- history) blocked any later row for that resident and flag.
-- After:  UNIQUE (resident_id, billing_flag_id) WHERE dismissed_at IS NULL, so
-- there is still at most one ACTIVE row per resident and flag, and any number of
-- dismissed rows may sit beside it.
--
-- Why (owner decision 2026-11-17): a dismissal of "Resident Out of Facility"
-- covers only the hold it was made for; a NEW hold must get a fresh active flag
-- while the old dismissed row stays as history. Every other flag keeps permanent
-- suppression through the sync function (migration 20261118043100), not through this
-- index.
--
-- Safe for everything that touches the table (checked 2026-11-17): no ON CONFLICT
-- or upsert targets this index anywhere; sync_payment_plan_billing_flag() and the
-- sync use "insert ... where not exists", which is unchanged; run_late_fees()
-- only reads. The index is created BEFORE the old one is dropped, so uniqueness
-- of active rows is never unenforced. No data is changed.
--
-- ORDER MATTERS: this file must sort before 20261118043100 (the sync), because
-- the new sync inserts a fresh row next to a dismissed one and the old full index
-- would reject that.

create unique index if not exists resident_billing_flag_active_uq
  on public.resident_billing_flag (resident_id, billing_flag_id)
  where dismissed_at is null;

drop index if exists public.resident_billing_flag_uq;
