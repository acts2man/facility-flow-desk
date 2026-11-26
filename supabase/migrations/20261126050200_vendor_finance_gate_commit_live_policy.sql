-- Commit the policy that ALREADY protects public.vendor on live, so the repository says what production does.
--
-- WHY: public.vendor holds tax_id_last4 (44 of 309 rows), tax_id_encrypted, tax_id_type, w9_url and ach_account_last4. On live
-- (read 2026-11-26) row security is ON with exactly ONE policy, `vendor_finance_only` (FOR ALL, authenticated,
-- USING / WITH CHECK has_finance_access()). That policy is in NO committed migration and in no ledger statement (it is only in
-- docs/agent/context/db-baseline.json), i.e. it was applied outside the deploy path. A from-empty replay, a rebuilt branch or a
-- later "tidy up" migration would not have it, and the table would then start with Supabase's default open table privileges.
-- The text of CLAUDE.md's backlog ("any signed-in login can read vendor") is therefore OUT OF DATE for the table itself; the
-- staff table's twin column (staff.tax_id_last4) was closed by 20261126031049.
--
-- WHAT THIS CHANGES ON LIVE: nothing. It enables RLS (already on) and creates the policy ONLY IF no policy of that name exists
-- (it does, so the statement is skipped). No grant, function, row or other policy is touched. Table privileges for anon / TRUNCATE
-- are handled by the separate table-privileges PR (#1213), which already lists public.vendor; this file does not repeat them.
--
-- WHO PASSES the gate (public.has_finance_access(), unchanged): an ACTIVE login that is platform admin, or has department /
-- departments 'accounting', or holds a live finance_access_grant. On 2026-11-26: 4 active logins (accounting_manager 1,
-- executive_director + app_manager as platform admins 2, office_manager via the accounting department 1); 0 live grants.
--
-- ROLLBACK: not provided on purpose. Dropping the policy would leave RLS on with no policy (deny all) for signed-in logins and
-- break Vendors, Expense Coding, the 1099 report and payouts; the live policy would be unaffected by this file's no-op anyway.

alter table public.vendor enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'vendor' and policyname = 'vendor_finance_only'
  ) then
    create policy vendor_finance_only on public.vendor
      for all to authenticated
      using (public.has_finance_access())
      with check (public.has_finance_access());
  end if;
end
$$;
