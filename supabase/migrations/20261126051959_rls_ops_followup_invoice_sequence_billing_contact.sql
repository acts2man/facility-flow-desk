-- RLS ops lane, PR 2 (follow-up to #1199): close invoice_sequence to nobody, and give billing_contact read access to the seats that
-- can compose email (plus the finance seats) and write access to the finance gate only.
-- Branch claude/rls-ops-followup-invoice-billing-contact. DRAFT. Needs an INDEPENDENT REVIEWER before merge (it changes who can reach
-- a money table's data and a contact table's data).
-- Proof (rolled back, live):  supabase/tests/rls_ops_followup/02_live_rollback_test.sql
-- Proof (throwaway Postgres): bash scripts/verify-rls-ops-followup-sql.sh
-- "Proven when" check (after merge): supabase/tests/rls_ops_followup/03_post_merge_check.sql
-- One-step undo (outside this folder, so a merge can never apply it): supabase/rollbacks/20261126051959_rollback_rls_ops_followup_invoice_sequence_billing_contact.sql
--
-- WHAT THIS DOES (owner decisions 2026-11-26)
--   invoice_sequence (14 rows live 2026-11-26: one counter per company and year)
--     BEFORE  the finance seats (can_use_billing_money_tables()) could read, insert, change and delete the counters through the API.
--     AFTER   NOBODY can, through the API: the four policies are dropped (row security stays ON, so "no policy" means "no access") and
--             the table privileges are taken away from the signed-in role. Only the two functions that claim invoice numbers use it, and
--             both are SECURITY DEFINER functions owned by postgres, which carries BYPASSRLS and owns the table, so they keep working:
--               claim_invoice_number(text, integer)   -> the number text, the only function that reads/writes the table
--               claim_invoice_number(uuid, uuid, date, ...) -> the one the app calls; it calls the first one
--             No client code, edge function, view, trigger or cron job touches the table (searched src/, supabase/functions/, live
--             pg_proc / pg_trigger / pg_class views / cron.job, 2026-11-26).
--   billing_contact (12 rows: name, type, email, phone, status, notes of the people who receive a resident's bills)
--     BEFORE  one policy, authenticated_all (FOR ALL, true / true): any signed-in login could read, change and delete every contact.
--     AFTER   read   can_read_billing_contacts() = the finance gate OR a seat that can compose email, i.e. a seat for which the app's
--                    canAccess(role, platformRole, '/communications', additionalRoles, tabAccess) is true:
--                      * PRIMARY functional role app_manager / executive_director / office_manager / compliance_manager (blanket nav) or
--                        it_department / accounting_manager / resident_services_coordinator / placement_agent (their allow-lists name it);
--                      * an ADDITIONAL role counts ONLY if it is one of the four allow-list roles (it_department, accounting_manager,
--                        resident_services_coordinator, placement_agent). The four blanket roles give nothing as an additional role:
--                        canAccess takes their path list from ROLE_NAV_ACCESS, where they have none;
--                      * a Communications tab grant, but only for a login that HAS a functional role (canAccess returns before it reads
--                        tab grants when there is none);
--                      * a platform admin with no functional role.
--                    A login with no functional role (no row, or a row with no role) gets nothing from additional roles or tab grants.
--             write  can_use_billing_money_tables() (insert, update, delete). Placement agents, Team Leads and every other non-finance
--                    seat can read but not change.
--             The email composer's recipient suggestions, the inbox contact panels and the resident Billing tab keep working for every
--             seat that can compose. A caregiver, Home Director or Home Admin WITHOUT a Communications grant can no longer read the
--             contacts (they cannot open the inbox).
--
-- SEATS (live 2026-11-26, roles only): all 8 active logins can compose email, so none loses the READ today:
--   accounting_manager, app_manager, executive_director, office_manager, both compliance_manager (Team Leads) and both placement_agent.
--   WRITE: accounting_manager, app_manager, executive_director, office_manager keep it. Both Team Leads and both placement agents lose it
--   (they could change every contact before).
--
-- WHAT STOPS WORKING FOR WHOM
--   * A placement agent can no longer ADD a billing contact from a resident's Billing tab (BillingProfileSection.create). They can still
--     pick from the existing contacts. Billing contacts are then added by a finance seat or on the Billing Contacts page.
--   * A Team Lead can no longer edit or delete a billing contact (they never had a screen for it; the sidebar hides the page).
--   * Nobody loses the ability to create an invoice: the invoice-number functions are unchanged and still run as their owner.
--
-- KEEPS WORKING (read from live pg_proc 2026-11-26)
--   * claim_invoice_number(text, integer) and claim_invoice_number(uuid, uuid, date, ...) are SECURITY DEFINER, search_path = public,
--     owned by postgres; the table is owned by postgres. Taking the table privileges away from `authenticated` does not touch the
--     owner's rights, and RLS does not apply to the owner. The proofs call the function the app calls, as a finance seat, and check the
--     counter moves.
--   * billing_contact's only trigger is trg_billing_contact_updated (set_updated_at(), touches only NEW).
--   * No SECURITY INVOKER function reads or writes either table. service_role, postgres and supabase_admin carry BYPASSRLS, so every
--     edge function (pay-portal, send-invoices, render-invoice-pdf, triggerCatchUpOnProfileCreate) and cron job is unaffected.
--
-- ALSO NOTICED, NOT CHANGED HERE (owner decision needed; recorded in docs/agent/RLS_OPS_LANE_PLANS.md)
--   * Both claim_invoice_number functions are executable by any signed-in login (they are SECURITY DEFINER and `authenticated` holds
--     EXECUTE). The nine-argument one creates a DRAFT invoice; the two-argument one only burns a number. Neither is touched by this PR.
--
-- WHAT IS DELIBERATELY NOT CHANGED
--   * Every other table, every other function, every cron job. No row is touched: row security never deletes data.
--   * Table privileges on billing_contact (the people-lane PR already removed TRUNCATE / REFERENCES / TRIGGER).
--
-- ORDERING. Version must be later than max(version) in the live ledger at merge time (20261126034100 when restamped, 2026-11-26) and
-- later than every open pull request's migration. Re-check immediately before merging (CLAUDE.md section 0A rule 3).

-- 1. Gate for reading billing contacts ----------------------------------------------------------------------------------------------
create or replace function public.can_read_billing_contacts()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.can_use_billing_money_tables()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- the PRIMARY functional role: the four blanket-nav roles, and the four whose allow-list names /communications
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager',
                                                  'it_department','accounting_manager','resident_services_coordinator','placement_agent')
             -- an ADDITIONAL role, only with a functional role, and only the four whose allow-list names /communications
             -- (the blanket roles give nothing as an additional role: canAccess reads their paths from ROLE_NAV_ACCESS, where they have none)
          or (normalize_role(fa.assigned_role) is not null
              and coalesce(fa.additional_roles, '[]'::jsonb) ?| array['it_department','accounting_manager',
                                                                      'resident_services_coordinator','placement_agent'])
             -- the Communications tab grant, only with a functional role (no functional role: no tab grant counts)
          or (normalize_role(fa.assigned_role) is not null
              and exists (select 1
                            from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                           where tok = 'Communications'))
             -- platform admin with no functional role (canAccess fallback)
          or (normalize_role(fa.assigned_role) is null and up.role = 'admin')
       )
  );
$fn$;

revoke all on function public.can_read_billing_contacts() from public, anon;
grant execute on function public.can_read_billing_contacts() to authenticated, service_role;

-- 2. invoice_sequence: nobody through the API ---------------------------------------------------------------------------------------
drop policy if exists invoice_sequence_select_finance_seat on public.invoice_sequence;
drop policy if exists invoice_sequence_insert_finance_seat on public.invoice_sequence;
drop policy if exists invoice_sequence_update_finance_seat on public.invoice_sequence;
drop policy if exists invoice_sequence_delete_finance_seat on public.invoice_sequence;
revoke all on table public.invoice_sequence from public, anon, authenticated;

-- 3. billing_contact: readers = finance + the seats that can compose email; writers = the finance gate ----------------------------------
drop policy if exists authenticated_all on public.billing_contact;
create policy billing_contact_select_reader on public.billing_contact for select to authenticated
  using ((select public.can_read_billing_contacts()));
create policy billing_contact_insert_finance_seat on public.billing_contact for insert to authenticated
  with check ((select public.can_use_billing_money_tables()));
create policy billing_contact_update_finance_seat on public.billing_contact for update to authenticated
  using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy billing_contact_delete_finance_seat on public.billing_contact for delete to authenticated
  using ((select public.can_use_billing_money_tables()));

-- 4. Self-check: any surprise aborts the whole migration ---------------------------------------------------------------------------------
do $check$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.invoice_sequence'::regclass) then
    raise exception 'self-check: row security is off on invoice_sequence';
  end if;
  if exists (select 1 from pg_policy where polrelid = 'public.invoice_sequence'::regclass) then
    raise exception 'self-check: invoice_sequence must have no policy';
  end if;
  if has_table_privilege('authenticated', 'public.invoice_sequence', 'select,insert,update,delete')
     or has_table_privilege('anon', 'public.invoice_sequence', 'select,insert,update,delete') then
    raise exception 'self-check: a client role still holds a privilege on invoice_sequence';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.billing_contact'::regclass) then
    raise exception 'self-check: row security is off on billing_contact';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = 'public.billing_contact'::regclass
              and (p.polname = 'authenticated_all'
                   or pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true')) then
    raise exception 'self-check: an open policy is left on billing_contact';
  end if;
  if (select count(*) from pg_policy where polrelid = 'public.billing_contact'::regclass) <> 4 then
    raise exception 'self-check: billing_contact must have exactly four policies';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.claim_invoice_number(text,integer)'::regprocedure)
     or not (select prosecdef from pg_proc where oid = 'public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text)'::regprocedure) then
    raise exception 'self-check: a claim_invoice_number function is not security definer; closing invoice_sequence would break invoicing';
  end if;
  if has_function_privilege('anon', 'public.can_read_billing_contacts()', 'execute') then
    raise exception 'self-check: anon can execute can_read_billing_contacts';
  end if;
end
$check$;
