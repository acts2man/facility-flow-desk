-- Rollback for 20261126010657 (people lane PR 1: Tier 0 + Tier 1). NOT in supabase/migrations on purpose: a merge must never apply it.
-- Puts the 19 Tier 1 tables back to the single open "any signed-in login can do anything" policy and returns TRUNCATE / REFERENCES /
-- TRIGGER to `authenticated` on the 121 Tier 0 tables, and (on PostgreSQL 17+ only) MAINTAIN to `authenticated` on the 121 and to `anon` on the 19
-- Tier 1 tables, exactly as measured on live 2026-11-26 (authenticated and anon each held all eight table privileges there). Idempotent.
-- anon on the 102 non-Tier-1 tables IS restored, table by table as measured on live 2026-11-26: all seven table privileges (and MAINTAIN on
-- PostgreSQL 17+) on the tables that held them, SELECT (+MAINTAIN) on app_config, SELECT/REFERENCES/TRIGGER/TRUNCATE (+MAINTAIN) on
-- staff_loan_event, and NOTHING on the nine tables that held none (backfill_plan, facility_document, holidays, invoice_pending_payment,
-- llc_sender, pay_portal_client_error, pni_payment, title22_condition, transport_driver).
-- Only run it if a screen is proven broken by the lock and a fix-forward is slower than reopening. Reopening is a security regression:
-- tell the owner first.
do $rb$
declare t text;
  t1 text[] := array['resend_inbound_webhook_log', 'ai_query_log', 'ssn_access_log', 'lic602_alert', 'lic603_alert', 'lic625_alert', 'insurance_alert', 'security_alert', 'impersonation_log', 'assessment_schedule', 'rcfe_assessment', 'mental_health_assessment', 'dementia_assessment', 'heavy_care_assessment', 'placement_decision', 'wrap_packet', 'pre_assessment', 'in_person_assessment', 'medical_assessment'];
  t0 text[] := array['accounting_customer', 'accounting_invoice', 'accounting_payment', 'activity_log', 'ai_knowledge', 'ai_query_log', 'app_config', 'assessment_schedule', 'assignment', 'backfill_plan', 'bank_account', 'bank_payment_match', 'bank_statement_balance', 'bank_transaction', 'bed', 'bed_lease_facility', 'billing_audit_log', 'billing_contact', 'billing_entity', 'billing_flag', 'billing_flag_group', 'budget_alert', 'care_home', 'care_home_file', 'care_note', 'cash_allocation_rule', 'collection_case', 'collection_effort', 'communication_attachment', 'communication_contact', 'communication_draft', 'communication_folder', 'communication_message', 'communication_thread', 'communication_thread_folder', 'communication_thread_read_state', 'dementia_assessment', 'disbursement_batch', 'disbursement_entry', 'document_template', 'expense_category', 'facility', 'facility_association', 'facility_document', 'facility_insurance_policy', 'facility_lease', 'facility_lease_payment', 'facility_maintenance', 'facility_service_contract', 'facility_utility_account', 'functional_assignment', 'health_flag', 'heavy_care_assessment', 'holidays', 'impersonation_log', 'in_person_assessment', 'incident_report', 'income_pathway', 'income_pathway_step', 'insurance_alert', 'insurance_policy', 'intercompany_reason', 'invoice_line_item', 'invoice_pending_payment', 'invoice_sequence', 'kb_acknowledgment', 'lead', 'lic602_alert', 'lic602_record', 'lic603_alert', 'lic603_record', 'lic625_alert', 'lic625_record', 'llc', 'llc_audit_log', 'llc_sender', 'medical_assessment', 'medication', 'medication_log', 'mental_health_assessment', 'note_follow_up', 'overage_request', 'partner_facility', 'pay_portal_client_error', 'payment_allocation', 'placement_decision', 'pni_payment', 'pre_assessment', 'rcfe_assessment', 'resend_inbound_webhook_log', 'resident', 'resident_alert', 'resident_billing_flag', 'resident_document', 'resident_health_flag', 'resident_hold_event', 'resident_income_pathway', 'resident_income_step', 'resident_note', 'resident_stay', 'room', 'security_alert', 'ssn_access_log', 'staff', 'staff_loan_event', 'staff_role_assignment', 'support_ticket', 'system_alert', 'task_reassignment_request', 'ticket_attachment', 'ticket_message', 'ticket_seen', 'timecard', 'title22_condition', 'transaction_allocation', 'transport_driver', 'user_coverage', 'user_facility_access', 'user_profile', 'vendor_rule', 'wrap_packet'];
  p record;
begin
  foreach t in array t1 loop
    for p in select policyname from pg_policies where schemaname='public' and tablename=t loop
      execute format('drop policy if exists %I on public.%I', p.policyname, t);
    end loop;
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)',
                   case when t in ('lic602_alert','lic603_alert','lic625_alert','insurance_alert','security_alert') then t || '_authenticated_all' else 'authenticated_all' end, t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete, truncate, references, trigger on public.%I to anon', t);
    if current_setting('server_version_num')::int >= 170000 then
      execute format('grant maintain on public.%I to anon', t);
      execute format('grant maintain on public.%I to authenticated', t);
    end if;
  end loop;
  foreach t in array t0 loop
    if to_regclass('public.' || quote_ident(t)) is not null then
      execute format('grant truncate, references, trigger on table public.%I to authenticated', t);
      if current_setting('server_version_num')::int >= 170000 then
        execute format('grant maintain on table public.%I to authenticated', t);
      end if;
    end if;
  end loop;
end
$rb$;
do $anon$
declare t text;
  t0 text[] := array['accounting_customer', 'accounting_invoice', 'accounting_payment', 'activity_log', 'ai_knowledge', 'ai_query_log', 'app_config', 'assessment_schedule', 'assignment', 'backfill_plan', 'bank_account', 'bank_payment_match', 'bank_statement_balance', 'bank_transaction', 'bed', 'bed_lease_facility', 'billing_audit_log', 'billing_contact', 'billing_entity', 'billing_flag', 'billing_flag_group', 'budget_alert', 'care_home', 'care_home_file', 'care_note', 'cash_allocation_rule', 'collection_case', 'collection_effort', 'communication_attachment', 'communication_contact', 'communication_draft', 'communication_folder', 'communication_message', 'communication_thread', 'communication_thread_folder', 'communication_thread_read_state', 'dementia_assessment', 'disbursement_batch', 'disbursement_entry', 'document_template', 'expense_category', 'facility', 'facility_association', 'facility_document', 'facility_insurance_policy', 'facility_lease', 'facility_lease_payment', 'facility_maintenance', 'facility_service_contract', 'facility_utility_account', 'functional_assignment', 'health_flag', 'heavy_care_assessment', 'holidays', 'impersonation_log', 'in_person_assessment', 'incident_report', 'income_pathway', 'income_pathway_step', 'insurance_alert', 'insurance_policy', 'intercompany_reason', 'invoice_line_item', 'invoice_pending_payment', 'invoice_sequence', 'kb_acknowledgment', 'lead', 'lic602_alert', 'lic602_record', 'lic603_alert', 'lic603_record', 'lic625_alert', 'lic625_record', 'llc', 'llc_audit_log', 'llc_sender', 'medical_assessment', 'medication', 'medication_log', 'mental_health_assessment', 'note_follow_up', 'overage_request', 'partner_facility', 'pay_portal_client_error', 'payment_allocation', 'placement_decision', 'pni_payment', 'pre_assessment', 'rcfe_assessment', 'resend_inbound_webhook_log', 'resident', 'resident_alert', 'resident_billing_flag', 'resident_document', 'resident_health_flag', 'resident_hold_event', 'resident_income_pathway', 'resident_income_step', 'resident_note', 'resident_stay', 'room', 'security_alert', 'ssn_access_log', 'staff', 'staff_loan_event', 'staff_role_assignment', 'support_ticket', 'system_alert', 'task_reassignment_request', 'ticket_attachment', 'ticket_message', 'ticket_seen', 'timecard', 'title22_condition', 'transaction_allocation', 'transport_driver', 'user_coverage', 'user_facility_access', 'user_profile', 'vendor_rule', 'wrap_packet'];
  none_held text[] := array['backfill_plan','facility_document','holidays','invoice_pending_payment','llc_sender','pay_portal_client_error','pni_payment','title22_condition','transport_driver'];
  pg17 boolean := current_setting('server_version_num')::int >= 170000;
begin
  foreach t in array t0 loop
    if to_regclass('public.' || quote_ident(t)) is null or t = any(none_held) then continue; end if;
    if t = 'app_config' then
      execute 'grant select on table public.app_config to anon';
    elsif t = 'staff_loan_event' then
      execute 'grant select, references, trigger, truncate on table public.staff_loan_event to anon';
    else
      execute format('grant select, insert, update, delete, truncate, references, trigger on table public.%I to anon', t);
    end if;
    if pg17 then execute format('grant maintain on table public.%I to anon', t); end if;
  end loop;
end
$anon$;
drop function if exists public.can_read_placement_assessment_documents();
drop function if exists public.can_read_security_logs();
drop function if exists public.can_read_people_admin_data();
