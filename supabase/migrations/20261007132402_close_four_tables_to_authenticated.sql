-- Close four RLS-off public tables to signed-in users.
--
-- Tables:
--   public.bed_lease_resident               (0 rows; referenced by no function)
--   public.collection_case_backup_20260730  (one-off backup; referenced by nothing)
--   public.payroll_import_detail_2024_2026  (one-off import; referenced by nothing)
--   public.staff_loan_payment               (read/written only by SECURITY DEFINER
--                                            loan RPCs owned by postgres)
--
-- Before: RLS off, authenticated held SELECT, INSERT, UPDATE, DELETE, TRUNCATE,
-- REFERENCES, TRIGGER, MAINTAIN (arwdDxtm) on all four, so any signed-in login
-- could read and write them through PostgREST. anon was revoked by
-- 20261007043130.
--
-- After: RLS on with NO policy, and no authenticated privileges. Only the
-- table owner (postgres) and service_role can touch them. The loan RPCs keep
-- working because they run as postgres, the table owner, and the tables are
-- not FORCE ROW LEVEL SECURITY. ai_readonly_reader holds BYPASSRLS and its
-- column grant on bed_lease_resident is unchanged.
--
-- Not touched: service_role grants, anon, any other table, function or grant.
--
-- Rollback (restore exactly what authenticated held, and disable RLS):
--   grant select, insert, update, delete, truncate, references, trigger, maintain
--     on table public.bed_lease_resident, public.collection_case_backup_20260730,
--              public.payroll_import_detail_2024_2026, public.staff_loan_payment
--     to authenticated;
--   alter table public.bed_lease_resident              disable row level security;
--   alter table public.collection_case_backup_20260730 disable row level security;
--   alter table public.payroll_import_detail_2024_2026 disable row level security;
--   alter table public.staff_loan_payment              disable row level security;

alter table public.bed_lease_resident              enable row level security;
alter table public.collection_case_backup_20260730 enable row level security;
alter table public.payroll_import_detail_2024_2026 enable row level security;
alter table public.staff_loan_payment              enable row level security;

revoke all privileges on table
  public.bed_lease_resident,
  public.collection_case_backup_20260730,
  public.payroll_import_detail_2024_2026,
  public.staff_loan_payment
from authenticated;
