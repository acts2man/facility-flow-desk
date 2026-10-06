-- ============================================================================
-- Deposit into another person's account — staff.payout_deposit_*
-- ============================================================================
-- THE PROBLEM
-- A few workers are paid into a bank account that belongs to someone else
-- (e.g. a spouse). Today that lives only as free text in staff.notes /
-- vendor.notes, so the Payout Preview, Payout Runs and the Record payment dialog
-- give no sign of whose account the money goes to, and a bank payee that reads
-- as a different person looks like a mis-payment.
--
-- WHAT THIS ADDS (three nullable columns on staff; nothing else)
--   payout_deposit_holder_staff_id  uuid → staff(id) ON DELETE SET NULL
--                                    the person whose account receives the deposit
--   payout_deposit_account_last4    text, exactly 4 digits or NULL
--                                    NEVER a full account number, anywhere
--   payout_deposit_note             text, free-form (e.g. "owner-approved")
--
-- WHAT THIS DOES NOT DO
--   • No backfill. Every existing row stays NULL; values are typed through the
--     staff edit screen after merge.
--   • No change to 1099 attribution. get_form_1099_report, contractor_payment,
--     check_register and vendor are untouched. This changes WHERE money is
--     deposited, never WHO earned it.
--   • No new write gate. These sit with payout_llc_override: the staff edit
--     screen shows them to payroll roles only, and the client strips them from
--     reads for everyone else (src/lib/payRateVisibility.js).
--
-- Re-runnable: every statement is IF NOT EXISTS / guarded.
-- Proofs: supabase/tests/payout_deposit_holder (scripts/verify-payout-deposit-holder-sql.sh).
-- ============================================================================

alter table public.staff
  add column if not exists payout_deposit_holder_staff_id uuid
    references public.staff(id) on delete set null;

alter table public.staff
  add column if not exists payout_deposit_account_last4 text;

alter table public.staff
  add column if not exists payout_deposit_note text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.staff'::regclass
      and conname = 'staff_payout_deposit_account_last4_chk'
  ) then
    alter table public.staff
      add constraint staff_payout_deposit_account_last4_chk
      check (payout_deposit_account_last4 is null or payout_deposit_account_last4 ~ '^[0-9]{4}$');
  end if;

  -- A worker cannot be their own "other person".
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.staff'::regclass
      and conname = 'staff_payout_deposit_holder_not_self_chk'
  ) then
    alter table public.staff
      add constraint staff_payout_deposit_holder_not_self_chk
      check (payout_deposit_holder_staff_id is null or payout_deposit_holder_staff_id <> id);
  end if;
end $$;

-- The FK lookup on delete of the holder row.
create index if not exists staff_payout_deposit_holder_idx
  on public.staff (payout_deposit_holder_staff_id)
  where payout_deposit_holder_staff_id is not null;

comment on column public.staff.payout_deposit_holder_staff_id is
  'Deposit into another person''s account: the staff member whose bank account receives this worker''s payouts (e.g. a spouse). Changes WHERE money is deposited only — it never changes 1099 attribution; income stays this worker''s. NULL = paid into the worker''s own account.';

comment on column public.staff.payout_deposit_account_last4 is
  'Last 4 digits of the other person''s deposit account, exactly 4 digits or NULL. Must match the bank''s payee setup. Never store a full account number. Changes WHERE money is deposited only — never 1099 attribution.';

comment on column public.staff.payout_deposit_note is
  'Free-text note on the deposit arrangement (e.g. "owner-approved"). Changes WHERE money is deposited only — never 1099 attribution.';
