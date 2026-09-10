-- ============================================================================
-- pni_transaction.llc_id is REQUIRED on every live row.
--
-- WHY. Two of the three UI paths that insert PNI (personal-needs) ledger rows
-- left llc_id NULL. ReconcileDepositDialog scopes its candidates to the bank
-- deposit's llc_id, and a NULL row escaped that scope: a Legacy Lane
-- (LLC-0006) resident's PNI reimbursement was offered as a candidate on an
-- Abundant Peace (LLC-0002) deposit. Reconciling it would have linked another
-- company's money to this company's bank deposit. The client now stamps
-- llc_id from resident.llc_id on every insert and refuses to save without
-- one; this constraint is the database's own refusal, so no code path —
-- present or future — can write an unattributed live row again.
--
-- NO BACKFILL HERE. The live rows were already repaired from resident.llc_id
-- (193 rows, then 54 more created on/after 2026-08-10). This migration adds
-- the guard only.
--
-- WHY A CHECK AND NOT `SET NOT NULL`. Verified read-only on the live project
-- immediately before writing this file (2026-09-10):
--
--     total rows                       373
--     live rows (deleted_at IS NULL)   365   <- all carry an llc_id
--     rows with llc_id IS NULL           6   <- ALL six are soft-deleted
--     rows with llc_id = ''              0
--     live rows with llc_id IS NULL      0
--
-- `ALTER COLUMN llc_id SET NOT NULL` validates every row including the six
-- soft-deleted ones and would FAIL to apply. Repairing those six is a data
-- write this migration is not allowed to make, so the guard is expressed as
-- a CHECK that requires an LLC on every row that is not soft-deleted. For
-- every insert and every update of a live row it is exactly as strict as
-- NOT NULL: a NULL or blank llc_id is rejected. Rows violating the predicate
-- today: 0, so it applies cleanly.
--
-- Once those six soft-deleted rows are repaired or purged, this can be
-- tightened to a plain NOT NULL in a follow-up migration.
-- ============================================================================

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.pni_transaction'::regclass
       and conname  = 'pni_transaction_llc_id_required'
  ) then
    alter table public.pni_transaction
      add constraint pni_transaction_llc_id_required
      check (nullif(btrim(llc_id), '') is not null or deleted_at is not null);
  end if;
end
$$;

comment on constraint pni_transaction_llc_id_required on public.pni_transaction is
  'Every live PNI row must carry the resident''s LLC code (resident.llc_id). A NULL llc_id escaped the per-LLC scope in deposit reconciliation and leaked one company''s PNI money onto another company''s bank deposit. Soft-deleted rows are exempt only because six historical ones predate the rule.';
