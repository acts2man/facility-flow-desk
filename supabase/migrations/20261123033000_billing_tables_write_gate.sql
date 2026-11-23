-- `billing_profile`, `accounting_invoice` and `payer_alias`: WRITES are now gated server-side. Reads are unchanged,
-- deliberately, and this file says why rather than leaving the reader to wonder.
--
-- WHERE THESE THREE STAND TODAY (read from live 2026-11-23). Each carries RLS with exactly ONE policy,
-- `authenticated_all`, `FOR ALL TO authenticated`, predicate literally `true`. So any signed-in login - a caregiver, a
-- home director, IT - can read AND WRITE every resident's rate, every invoice and every payer rule. `anon` holds a
-- table-level grant but no policy, so it reads nothing; that stays as it is.
--
-- WHAT THIS CHANGES: INSERT / UPDATE / DELETE only, behind `public.can_write_billing_data()`.
--
-- WHY WRITES FIRST, AND WHY READS ARE NOT TOUCHED HERE. The audit that produced this file measured the read surface:
-- 31 pages read these three tables, and TWO of them - `Dashboard.jsx` and `Pipeline.jsx` - call
-- `BillingProfile.list()` unconditionally, for EVERY seat, including a caregiver whose only route is `/`. They use it
-- for non-monetary fields (`resident_id`, `status`, `billing_type`, the recuperative dates) and never read
-- `rate_amount`. A column-level revoke would be the narrow answer, except that PostgREST issues `select *` for
-- `.list()`, so revoking a column breaks the whole read. Restricting reads therefore needs a client change on those
-- pages (name the columns, or gate the query behind a finance predicate) - a product decision about what a caregiver's
-- dashboard may compute, which is the owner's call and not something to guess inside a migration. It is recorded in
-- docs/agent/SECURITY_REVIEW_BACKLOG.md with the exact blocker. Writes have no such entanglement, and writes are
-- where the damage is: `accounting_invoice.balance` is the AR source of truth (CLAUDE.md section 17), and a rate on
-- `billing_profile` drives every future invoice.
--
-- HOW THE ALLOWED SET WAS CHOSEN. It is a faithful mirror of the app's OWN route ACL (`ROLE_NAV_ACCESS` in
-- src/lib/permissions.js), so no seat loses something it can do today:
--   * unrestricted nav (`null`): executive_director, office_manager, compliance_manager, app_manager
--   * explicit lists that reach a billing write surface: accounting_manager, resident_services_coordinator
--     (both list /billing-profiles, /payer-aliases, /residents/:id, /invoice-automation, /pending-activations)
--   * placement_agent: its list reaches /residents/:id, whose Billing tab has NO role gate of its own, so a placement
--     agent can edit a billing profile today. It is INCLUDED here so this migration takes nothing away. Whether that
--     seat should be able to change a resident's rate is a real question, recorded as a follow-up - not answered by a
--     migration whose job is to stop the seats that were never meant to write at all.
--   * plus platform admin, and `has_finance_access()` (so a temporary finance_access_grant works as it does elsewhere).
-- EXCLUDED: caregiver, care_home_staff, care_home_admin, home_admin, home_director, care_home_director,
-- it_department. Measured: NONE of them reaches any page that writes these tables, so excluding them cannot break
-- anything they can do today.
--
-- WHAT STILL WRITES FREELY. `service_role` bypasses RLS, and every SECURITY DEFINER function runs as its owner, so the
-- billing engine, the schedulers and the edge functions are unaffected. Checked: there is no SECURITY INVOKER function
-- in `public` that writes any of the three tables, so the client paths enumerated above are the only writers that RLS
-- governs.

create or replace function public.can_write_billing_data() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  -- The established finance predicate, not re-implemented.
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator', 'placement_agent'))
     );
$fn$;
revoke all on function public.can_write_billing_data() from public, anon;
grant execute on function public.can_write_billing_data() to authenticated, service_role;

comment on function public.can_write_billing_data() is
  'Who may INSERT / UPDATE / DELETE billing_profile, accounting_invoice and payer_alias. Mirrors the app''s own route ACL (ROLE_NAV_ACCESS): the seats that can reach a page which writes these tables, plus platform admin and has_finance_access(). Reads are NOT gated by this - see the migration header. Primary functional role only; it reads auth.uid() and never a client-supplied role.';

-- Reads stay exactly as they are; writes get their own gate. The single FOR ALL policy is replaced by four, so that
-- "read" and "write" are separately legible instead of one `true` standing for both.
do $policies$
declare t text;
begin
  foreach t in array array['billing_profile', 'accounting_invoice', 'payer_alias'] loop
    execute format('drop policy if exists authenticated_all on public.%I', t);
    execute format('drop policy if exists %I_select_authenticated on public.%I', t, t);
    execute format('drop policy if exists %I_insert_billing_writer on public.%I', t, t);
    execute format('drop policy if exists %I_update_billing_writer on public.%I', t, t);
    execute format('drop policy if exists %I_delete_billing_writer on public.%I', t, t);

    -- UNCHANGED from `authenticated_all`: every signed-in login still reads every row.
    execute format('create policy %I_select_authenticated on public.%I for select to authenticated using (true)', t, t);
    execute format('create policy %I_insert_billing_writer on public.%I for insert to authenticated with check (public.can_write_billing_data())', t, t);
    execute format('create policy %I_update_billing_writer on public.%I for update to authenticated using (public.can_write_billing_data()) with check (public.can_write_billing_data())', t, t);
    execute format('create policy %I_delete_billing_writer on public.%I for delete to authenticated using (public.can_write_billing_data())', t, t);
  end loop;
end $policies$;
