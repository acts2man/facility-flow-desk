-- ONE-STEP UNDO for supabase/migrations/20261126015100_rls_ops_safe_now.sql.
-- NOT in supabase/migrations on purpose, so a merge can never apply it. Run by hand only, in one transaction, and only on the
-- owner's say-so. It puts every policy, the old money-gate function (with compliance_manager) and the old guard function back
-- exactly as they were on live 2026-11-26, then drops the two new gate functions. No row is touched.

begin;

drop policy if exists bank_account_select_finance_seat on public.bank_account;
drop policy if exists bank_account_insert_finance_seat on public.bank_account;
drop policy if exists bank_account_update_finance_seat on public.bank_account;
drop policy if exists bank_account_delete_finance_seat on public.bank_account;
create policy authenticated_all on public.bank_account for all to authenticated using (true) with check (true);
drop policy if exists bank_transaction_select_finance_seat on public.bank_transaction;
drop policy if exists bank_transaction_insert_finance_seat on public.bank_transaction;
drop policy if exists bank_transaction_update_finance_seat on public.bank_transaction;
drop policy if exists bank_transaction_delete_finance_seat on public.bank_transaction;
create policy authenticated_all on public.bank_transaction for all to authenticated using (true) with check (true);
drop policy if exists bank_payment_match_select_finance_seat on public.bank_payment_match;
drop policy if exists bank_payment_match_insert_finance_seat on public.bank_payment_match;
drop policy if exists bank_payment_match_update_finance_seat on public.bank_payment_match;
drop policy if exists bank_payment_match_delete_finance_seat on public.bank_payment_match;
create policy authenticated_all on public.bank_payment_match for all to authenticated using (true) with check (true);
drop policy if exists bank_statement_balance_select_finance_seat on public.bank_statement_balance;
drop policy if exists bank_statement_balance_insert_finance_seat on public.bank_statement_balance;
drop policy if exists bank_statement_balance_update_finance_seat on public.bank_statement_balance;
drop policy if exists bank_statement_balance_delete_finance_seat on public.bank_statement_balance;
create policy authenticated_all on public.bank_statement_balance for all to authenticated using (true) with check (true);
drop policy if exists transaction_allocation_select_finance_seat on public.transaction_allocation;
drop policy if exists transaction_allocation_insert_finance_seat on public.transaction_allocation;
drop policy if exists transaction_allocation_update_finance_seat on public.transaction_allocation;
drop policy if exists transaction_allocation_delete_finance_seat on public.transaction_allocation;
create policy authenticated_all on public.transaction_allocation for all to authenticated using (true) with check (true);
drop policy if exists payment_allocation_select_finance_seat on public.payment_allocation;
drop policy if exists payment_allocation_insert_finance_seat on public.payment_allocation;
drop policy if exists payment_allocation_update_finance_seat on public.payment_allocation;
drop policy if exists payment_allocation_delete_finance_seat on public.payment_allocation;
create policy authenticated_all on public.payment_allocation for all to authenticated using (true) with check (true);
drop policy if exists cash_allocation_rule_select_finance_seat on public.cash_allocation_rule;
drop policy if exists cash_allocation_rule_insert_finance_seat on public.cash_allocation_rule;
drop policy if exists cash_allocation_rule_update_finance_seat on public.cash_allocation_rule;
drop policy if exists cash_allocation_rule_delete_finance_seat on public.cash_allocation_rule;
create policy authenticated_all on public.cash_allocation_rule for all to authenticated using (true) with check (true);
drop policy if exists disbursement_batch_select_finance_seat on public.disbursement_batch;
drop policy if exists disbursement_batch_insert_finance_seat on public.disbursement_batch;
drop policy if exists disbursement_batch_update_finance_seat on public.disbursement_batch;
drop policy if exists disbursement_batch_delete_finance_seat on public.disbursement_batch;
create policy authenticated_all on public.disbursement_batch for all to authenticated using (true) with check (true);
drop policy if exists disbursement_entry_select_finance_seat on public.disbursement_entry;
drop policy if exists disbursement_entry_insert_finance_seat on public.disbursement_entry;
drop policy if exists disbursement_entry_update_finance_seat on public.disbursement_entry;
drop policy if exists disbursement_entry_delete_finance_seat on public.disbursement_entry;
create policy authenticated_all on public.disbursement_entry for all to authenticated using (true) with check (true);
drop policy if exists vendor_rule_select_finance_seat on public.vendor_rule;
drop policy if exists vendor_rule_insert_finance_seat on public.vendor_rule;
drop policy if exists vendor_rule_update_finance_seat on public.vendor_rule;
drop policy if exists vendor_rule_delete_finance_seat on public.vendor_rule;
create policy authenticated_all on public.vendor_rule for all to authenticated using (true) with check (true);
drop policy if exists intercompany_reason_select_finance_seat on public.intercompany_reason;
drop policy if exists intercompany_reason_insert_finance_seat on public.intercompany_reason;
drop policy if exists intercompany_reason_update_finance_seat on public.intercompany_reason;
drop policy if exists intercompany_reason_delete_finance_seat on public.intercompany_reason;
create policy authenticated_all on public.intercompany_reason for all to authenticated using (true) with check (true);
drop policy if exists invoice_sequence_select_finance_seat on public.invoice_sequence;
drop policy if exists invoice_sequence_insert_finance_seat on public.invoice_sequence;
drop policy if exists invoice_sequence_update_finance_seat on public.invoice_sequence;
drop policy if exists invoice_sequence_delete_finance_seat on public.invoice_sequence;
create policy authenticated_all on public.invoice_sequence for all to authenticated using (true) with check (true);
drop policy if exists budget_alert_select_finance_seat on public.budget_alert;
drop policy if exists budget_alert_insert_finance_seat on public.budget_alert;
drop policy if exists budget_alert_update_finance_seat on public.budget_alert;
drop policy if exists budget_alert_delete_finance_seat on public.budget_alert;
create policy budget_alert_authenticated_all on public.budget_alert for all to authenticated using (true) with check (true);

drop policy if exists llc_select_signed_in on public.llc;
drop policy if exists llc_insert_llc_editor on public.llc;
drop policy if exists llc_update_llc_editor on public.llc;
drop policy if exists llc_delete_llc_editor on public.llc;
create policy authenticated_all on public.llc for all to authenticated using (true) with check (true);

drop policy if exists expense_category_select_signed_in on public.expense_category;
drop policy if exists expense_category_insert_category_manager on public.expense_category;
drop policy if exists expense_category_update_category_manager on public.expense_category;
drop policy if exists expense_category_delete_category_manager on public.expense_category;
create policy authenticated_all on public.expense_category for all to authenticated using (true) with check (true);

drop policy if exists llc_audit_log_select_llc_editor on public.llc_audit_log;
drop policy if exists llc_audit_log_insert_llc_editor on public.llc_audit_log;
create policy authenticated_all on public.llc_audit_log for all to authenticated using (true) with check (true);

create policy authenticated_all on public.ai_knowledge for all to authenticated using (true) with check (true);
create policy authenticated_all on public.overage_request for all to authenticated using (true) with check (true);

drop policy if exists pni_payment_select_finance_seat on public.pni_payment;
create policy pni_payment_authenticated_read on public.pni_payment for select to authenticated using (true);
drop policy if exists staff_loan_event_select_finance_seat on public.staff_loan_event;
create policy staff_loan_event_read on public.staff_loan_event for select to authenticated using (true);

-- the guard goes back to running as its caller, with no pinned search_path (as on live before)
alter function public.guard_payment_not_income_coded() security invoker reset search_path;
-- and gets its open execute rights back (public and anon), as on live before
grant execute on function public.guard_payment_not_income_coded() to public, anon;

-- the money gate goes back to listing compliance_manager (the function every other money table's policy calls)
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
             -- the four full-access seats (canAccess short-circuit; primary role only)
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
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

drop function if exists public.can_edit_llc_records();
drop function if exists public.can_manage_expense_categories();

do $check$
begin
  if not exists (select 1 from pg_policy where polrelid = 'public.bank_transaction'::regclass and polname = 'authenticated_all') then
    raise exception 'rollback self-check: authenticated_all is not back on bank_transaction';
  end if;
  if pg_get_functiondef('public.can_use_billing_money_tables()'::regprocedure) not like '%''compliance_manager''%' then
    raise exception 'rollback self-check: compliance_manager is not back in the money gate';
  end if;
end
$check$;

commit;
