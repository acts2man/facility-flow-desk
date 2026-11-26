-- RLS ops lane, PR 1 ("safe now"): close 13 money tables to the finance seats, lock WRITES (reads stay open) on llc and
-- expense_category, close five small tables, and take the Team Lead (compliance_manager) out of the shared money gate.
-- Branch claude/rls-ops-safe-now. DRAFT. Needs an INDEPENDENT REVIEWER before merge (it changes who can reach money tables).
-- Proof (rolled back, live):  supabase/tests/rls_ops_safe_now/02_live_rollback_test.sql
-- Proof (throwaway Postgres): bash scripts/verify-rls-ops-sql.sh
-- One-step undo (outside this folder, so a merge can never apply it): supabase/rollbacks/20261126013500_rollback_rls_ops_safe_now.sql
-- Plans for everything NOT done here: docs/agent/RLS_OPS_LANE_PLANS.md
--
-- THE PROBLEM. Every table below has ONE policy, `authenticated_all` (FOR ALL TO authenticated, using true / with check true):
-- any signed-in login, a caregiver included, can read, change or delete it through the API. Read from live 2026-11-26:
-- bank_account 16 rows, bank_transaction 15,672, bank_payment_match 86, bank_statement_balance 3, transaction_allocation 19,986,
-- payment_allocation 196, cash_allocation_rule 2, disbursement_batch 703, disbursement_entry 3,743, vendor_rule 96,
-- intercompany_reason 6, invoice_sequence 14, budget_alert 0, llc 20, expense_category 45, ai_knowledge 11, llc_audit_log 2,
-- pni_payment 4, staff_loan_event 6, overage_request 0.
--
-- WHO CAN DO WHAT AFTER (this is the table the reviewer checks)
--   13 money tables  bank_account, bank_transaction, bank_payment_match, bank_statement_balance, transaction_allocation,
--                    payment_allocation, cash_allocation_rule, disbursement_batch, disbursement_entry, vendor_rule,
--                    intercompany_reason, invoice_sequence, budget_alert
--       read + write  can_use_billing_money_tables(): the finance seats only (see the function below). Placement agents, Home
--                     Directors, caregivers, IT, Home Admins and now Team Leads get NOTHING. Signed out: nothing.
--   llc              read   every signed-in login (names are shown on dozens of pages; unchanged)
--                    write  can_edit_llc_records() = the finance gate OR a System Settings tab grant (the seats that can open
--                           the LLC directory and its edit dialog). Team Leads, Home Directors, placement, caregivers: no write.
--   expense_category read   every signed-in login (coding pickers; unchanged)
--                    write  can_manage_expense_categories() = primary role executive_director / office_manager / app_manager
--                           (byte-for-byte canManageExpenseCategories() in src/lib/permissions.js)
--   llc_audit_log    read + insert  can_edit_llc_records() (update_llc_details() is SECURITY INVOKER and writes it as the
--                           caller, so the editors must be able to insert). No update, no delete: it is an audit trail.
--   ai_knowledge, overage_request   NO policy for a signed-in login: service role / the owner only. ai_knowledge is read only
--                           by the ai-triage-ticket edge function (service key); overage_request is read by nothing.
--   pni_payment, staff_loan_event   read  can_use_billing_money_tables() (was: any signed-in login). pni_payment is read only
--                           by the pay-portal and stripe-webhook edge functions (service key); staff_loan_event is reached only
--                           through SECURITY DEFINER staff_loan_* / get_loan_events functions. No screen reads either table.
--
-- GAP 1 (Team Leads on money tables). can_use_billing_money_tables() listed compliance_manager among the four "full-access"
-- primary roles, so a Team Lead could read AND write intercompany_transfer, mastercare_remittance, mastercare_report_dispatch,
-- billing_exception, pni_transaction, pni_statement, promise_to_pay, receipt_pending and the three bed_lease_payout_* tables by
-- typing a page address (canAccess gives compliance_manager blanket ROUTE access; their sidebar hides those pages). It is
-- removed from the primary-role list. Everything else in the function is byte-for-byte what is live.
--   EVERY OBJECT THAT SHARES THIS FUNCTION (read from live 2026-11-26; so nothing else is closed by surprise):
--     functions   can_read_resident_billing_tables(), can_use_bed_lease_payouts()  (both just call it)
--     policies    billing_exception, intercompany_transfer, mastercare_remittance, mastercare_report_dispatch, pni_statement,
--                 pni_transaction, promise_to_pay, receipt_pending (all four commands where present), and the three
--                 bed_lease_payout_* tables (through can_use_bed_lease_payouts), plus the tables in this file.
--     views       none.   storage policies   none.   client code   none (no JS mirror of the function).
--   WHAT A TEAM LEAD LOSES, IN PLAIN WORDS. Today (live 2026-11-26) two active Team Leads hold no finance tab, no accounting
--   department and no extra role, so they lose exactly what the primary role gave them: the ability to open and change
--   intercompany transfers, MasterCare remittances and report dispatches, billing exceptions, PNI transactions and statements,
--   promises to pay, card-receipt requests, bed-lease payouts, bank accounts, bank lines, payroll batches and the rest above.
--   On a resident's page they no longer see the amber "bed-lease payouts still active" badge or the stop-payouts prompt when
--   discharging; the prompt is only a convenience, because the database trigger that stops payouts on discharge is a
--   SECURITY DEFINER function and still runs. They keep every non-money screen. A Team Lead who is later given the accounting
--   department, a finance grant, an accounting role or a Finance tab keeps money access through that, as intended.
--
-- KEEPS WORKING (found by reading every function that touches these tables)
--   * guard_payment_not_income_coded() is a SECURITY INVOKER trigger on accounting_payment. It asks "is this deposit already
--     coded?" by reading bank_transaction and transaction_allocation AS THE CALLER. With row security those reads would return
--     nothing for a seat outside the finance gate, and the guard would silently let a coded deposit be matched to invoices.
--     ALTER FUNCTION ... SECURITY DEFINER SET search_path = public; the body is unchanged, so the check sees every row, as today.
--   * The other functions that touch these tables are SECURITY DEFINER (they ignore row security) or are invoker functions that
--     only finance / payroll seats call (payout_run_*, generate_disbursement_batch, get_payout_runs, ingest_bank_transactions,
--     auto_match_deposits, match_deposit_to_payments, suggest_payment_matches, code_transaction, auto_code_transactions,
--     find_payee_matches, get_reserve_targets, payout_default_bank_account, payments_ui_category_id); the payroll tier
--     (app_manager / executive_director / office_manager) is inside the finance gate. update_llc_details() (invoker) is covered
--     by can_edit_llc_records() above.
--   * service_role, postgres, supabase_admin and ai_readonly_reader carry BYPASSRLS (read from live), so every edge function,
--     cron job, migration and the AI read-only layer is unaffected.
--   * views over these tables: v_payout_summary and v_invoice_pending_payment are security_invoker, so the caller's own rights apply.
--
-- KNOWN SIDE EFFECTS (each is listed in the PR for the owner)
--   * A seat outside the finance gate sees EMPTY payment history, bank-line and allocation lists on a resident's Billing tab and
--     0 in the finance badge (RLS returns zero rows, it does not raise an error). That is the owner's rule: no money for
--     placement agents.
--   * The finance and bank pages opened by a Billing, Reports or Setup tab grant (not a Finance / Bank Activity grant) show
--     empty tables for that grant. No active login holds those grants today; gap 2 is written up as a proposal, not built here.
--
-- WHAT IS DELIBERATELY NOT CHANGED
--   * TRUNCATE / REFERENCES / TRIGGER grants (the people-lane PR owns that cleanup), bed_lease_facility, invoice_pending_payment
--     (read by InvoiceDrawer from a resident's Billing tab and FinanceReports), partner_facility (the Partner Facilities page
--     uses it), accounting_payment, collection_case, system_alert, the inbox, every other table, every cron job.
--   * No row is touched: row security never deletes data.
--
-- ORDERING. Version must be later than max(version) in the live ledger at merge time (20261126013000 when restamped, 2026-11-26)
-- and later than every open pull request's migration. Re-check immediately before merging (CLAUDE.md section 0A rule 3).

-- 1. Gates ---------------------------------------------------------------------------------------------------------------

-- Same function as live; the ONLY change is that 'compliance_manager' is gone from the primary-role list (gap 1).
create or replace function public.can_use_billing_money_tables()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.has_finance_access()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- the three full-access seats that run finance (primary role only). compliance_manager (Team Lead) removed:
             -- it keeps blanket ROUTE access in canAccess, but it has no payroll or bank-import access, so it gets no
             -- money-table access here either.
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
             -- owner decision 2026-11-24: accounting_manager and resident_services_coordinator keep read + write,
             -- as the primary OR an additional role
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
             -- tab grants that open the finance and bank pages
          or exists (select 1
                       from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Finance' or tok like 'Bank Activity%')
             -- platform admin with no functional role (canAccess fallback)
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;

-- Who may edit the company records (LLC directory and its edit dialog). Routes: accounting_manager, resident_services_coordinator,
-- the four blanket roles and the System Settings tab grant (permissions.js). Team Lead is left out like every other money gate.
create or replace function public.can_edit_llc_records()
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
     where up.id = auth.uid()
       and up.is_active
       and exists (select 1
                     from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                    where tok = 'System Settings' or tok like 'System Settings:%')
  );
$fn$;

-- Who may add / rename / archive expense categories: byte-for-byte canManageExpenseCategories() in src/lib/permissions.js.
create or replace function public.can_manage_expense_categories()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and normalize_role(fa.assigned_role) in ('executive_director','office_manager','app_manager')
  );
$fn$;

revoke all on function public.can_use_billing_money_tables()   from public, anon;
revoke all on function public.can_edit_llc_records()           from public, anon;
revoke all on function public.can_manage_expense_categories()  from public, anon;
grant execute on function public.can_use_billing_money_tables()  to authenticated, service_role;
grant execute on function public.can_edit_llc_records()          to authenticated, service_role;
grant execute on function public.can_manage_expense_categories() to authenticated, service_role;

-- Keep the "already coded" deposit guard seeing every row (see KEEPS WORKING). Body unchanged.
alter function public.guard_payment_not_income_coded() security definer set search_path to 'public';
-- It is a trigger function, so nobody can call it directly (0A000), but it was created with the database's default open execute
-- rights. Same rule as the three gate functions: PUBLIC and anon lose EXECUTE; authenticated and service_role keep it as today.
-- Firing the trigger needs no EXECUTE right, and the proof tests exactly that.
revoke all on function public.guard_payment_not_income_coded() from public, anon;

-- 2. The 13 money tables: finance seats only ------------------------------------------------------------------------------

drop policy if exists authenticated_all on public.bank_account;
create policy bank_account_select_finance_seat on public.bank_account for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy bank_account_insert_finance_seat on public.bank_account for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy bank_account_update_finance_seat on public.bank_account for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy bank_account_delete_finance_seat on public.bank_account for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.bank_transaction;
create policy bank_transaction_select_finance_seat on public.bank_transaction for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy bank_transaction_insert_finance_seat on public.bank_transaction for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy bank_transaction_update_finance_seat on public.bank_transaction for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy bank_transaction_delete_finance_seat on public.bank_transaction for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.bank_payment_match;
create policy bank_payment_match_select_finance_seat on public.bank_payment_match for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy bank_payment_match_insert_finance_seat on public.bank_payment_match for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy bank_payment_match_update_finance_seat on public.bank_payment_match for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy bank_payment_match_delete_finance_seat on public.bank_payment_match for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.bank_statement_balance;
create policy bank_statement_balance_select_finance_seat on public.bank_statement_balance for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy bank_statement_balance_insert_finance_seat on public.bank_statement_balance for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy bank_statement_balance_update_finance_seat on public.bank_statement_balance for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy bank_statement_balance_delete_finance_seat on public.bank_statement_balance for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.transaction_allocation;
create policy transaction_allocation_select_finance_seat on public.transaction_allocation for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy transaction_allocation_insert_finance_seat on public.transaction_allocation for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy transaction_allocation_update_finance_seat on public.transaction_allocation for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy transaction_allocation_delete_finance_seat on public.transaction_allocation for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.payment_allocation;
create policy payment_allocation_select_finance_seat on public.payment_allocation for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy payment_allocation_insert_finance_seat on public.payment_allocation for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy payment_allocation_update_finance_seat on public.payment_allocation for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy payment_allocation_delete_finance_seat on public.payment_allocation for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.cash_allocation_rule;
create policy cash_allocation_rule_select_finance_seat on public.cash_allocation_rule for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy cash_allocation_rule_insert_finance_seat on public.cash_allocation_rule for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy cash_allocation_rule_update_finance_seat on public.cash_allocation_rule for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy cash_allocation_rule_delete_finance_seat on public.cash_allocation_rule for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.disbursement_batch;
create policy disbursement_batch_select_finance_seat on public.disbursement_batch for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy disbursement_batch_insert_finance_seat on public.disbursement_batch for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy disbursement_batch_update_finance_seat on public.disbursement_batch for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy disbursement_batch_delete_finance_seat on public.disbursement_batch for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.disbursement_entry;
create policy disbursement_entry_select_finance_seat on public.disbursement_entry for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy disbursement_entry_insert_finance_seat on public.disbursement_entry for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy disbursement_entry_update_finance_seat on public.disbursement_entry for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy disbursement_entry_delete_finance_seat on public.disbursement_entry for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.vendor_rule;
create policy vendor_rule_select_finance_seat on public.vendor_rule for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy vendor_rule_insert_finance_seat on public.vendor_rule for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy vendor_rule_update_finance_seat on public.vendor_rule for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy vendor_rule_delete_finance_seat on public.vendor_rule for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.intercompany_reason;
create policy intercompany_reason_select_finance_seat on public.intercompany_reason for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy intercompany_reason_insert_finance_seat on public.intercompany_reason for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy intercompany_reason_update_finance_seat on public.intercompany_reason for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy intercompany_reason_delete_finance_seat on public.intercompany_reason for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists authenticated_all on public.invoice_sequence;
create policy invoice_sequence_select_finance_seat on public.invoice_sequence for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_insert_finance_seat on public.invoice_sequence for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_update_finance_seat on public.invoice_sequence for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_delete_finance_seat on public.invoice_sequence for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop policy if exists budget_alert_authenticated_all on public.budget_alert;
create policy budget_alert_select_finance_seat on public.budget_alert for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy budget_alert_insert_finance_seat on public.budget_alert for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy budget_alert_update_finance_seat on public.budget_alert for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy budget_alert_delete_finance_seat on public.budget_alert for delete to authenticated using ((select public.can_use_billing_money_tables()));

-- 3. llc and expense_category: reads stay open, writes are gated -----------------------------------------------------------
drop policy if exists authenticated_all on public.llc;
create policy llc_select_signed_in on public.llc for select to authenticated using (true);
create policy llc_insert_llc_editor on public.llc for insert to authenticated with check ((select public.can_edit_llc_records()));
create policy llc_update_llc_editor on public.llc for update to authenticated using ((select public.can_edit_llc_records())) with check ((select public.can_edit_llc_records()));
create policy llc_delete_llc_editor on public.llc for delete to authenticated using ((select public.can_edit_llc_records()));

drop policy if exists authenticated_all on public.expense_category;
create policy expense_category_select_signed_in on public.expense_category for select to authenticated using (true);
create policy expense_category_insert_category_manager on public.expense_category for insert to authenticated with check ((select public.can_manage_expense_categories()));
create policy expense_category_update_category_manager on public.expense_category for update to authenticated using ((select public.can_manage_expense_categories())) with check ((select public.can_manage_expense_categories()));
create policy expense_category_delete_category_manager on public.expense_category for delete to authenticated using ((select public.can_manage_expense_categories()));

-- 4. llc_audit_log: editors read and append, nobody changes history ---------------------------------------------------------
drop policy if exists authenticated_all on public.llc_audit_log;
create policy llc_audit_log_select_llc_editor on public.llc_audit_log for select to authenticated using ((select public.can_edit_llc_records()));
create policy llc_audit_log_insert_llc_editor on public.llc_audit_log for insert to authenticated with check ((select public.can_edit_llc_records()));

-- 5. Tables no screen uses: service role / owner only ----------------------------------------------------------------------
drop policy if exists authenticated_all on public.ai_knowledge;
drop policy if exists authenticated_all on public.overage_request;

-- 6. Read-open tables nothing on screen reads: finance gate -----------------------------------------------------------------
drop policy if exists pni_payment_authenticated_read on public.pni_payment;
create policy pni_payment_select_finance_seat on public.pni_payment for select to authenticated using ((select public.can_use_billing_money_tables()));
drop policy if exists staff_loan_event_read on public.staff_loan_event;
create policy staff_loan_event_select_finance_seat on public.staff_loan_event for select to authenticated using ((select public.can_use_billing_money_tables()));

-- 7. Self-check: any surprise aborts the whole migration -------------------------------------------------------------------
do $check$
declare t text; v_def text;
begin
  foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
    'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
    'invoice_sequence','budget_alert','llc','expense_category','llc_audit_log','ai_knowledge','overage_request','pni_payment','staff_loan_event']
  loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'self-check: row security is off on %', t;
    end if;
    if exists (select 1 from pg_policy p where p.polrelid = ('public.' || t)::regclass and p.polname in ('authenticated_all','budget_alert_authenticated_all')) then
      raise exception 'self-check: an authenticated_all policy is still on %', t;
    end if;
    -- the only literal-true policies allowed are the two deliberate read-open ones
    if exists (select 1 from pg_policy p where p.polrelid = ('public.' || t)::regclass
                and (pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true')
                and not (t in ('llc','expense_category') and p.polcmd = 'r')) then
      raise exception 'self-check: a literal-true policy is left on %', t;
    end if;
  end loop;
  if (select count(*) from pg_policy where polrelid in ('public.ai_knowledge'::regclass, 'public.overage_request'::regclass)) <> 0 then
    raise exception 'self-check: ai_knowledge / overage_request must have no policy';
  end if;
  select pg_get_functiondef('public.can_use_billing_money_tables()'::regprocedure) into v_def;
  if v_def like '%''compliance_manager''%' then
    raise exception 'self-check: compliance_manager is still in the money gate';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.guard_payment_not_income_coded()'::regprocedure) then
    raise exception 'self-check: guard_payment_not_income_coded is not security definer';
  end if;
end
$check$;
