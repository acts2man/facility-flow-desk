-- PEOPLE LANE, PR 1 of 3 (Tier 0 + Tier 1). Approved by the owner 2026-11-26.
-- Proof (rolled back, one batch): supabase/tests/rls_people_tier1/01_rollback_test.sql
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/<this stamp>_rollback_rls_people_tier0_tier1.sql
--
-- TIER 0. Every one of the 121 tables below carries a policy whose condition is literally `true` for signed-in logins (measured on
-- live 2026-11-26). They also hand any signed-in login TRUNCATE, REFERENCES and TRIGGER, and TRUNCATE ignores row security: one
-- call empties the table. This revokes those three from `authenticated` on all 121. Checked first (2026-11-26):
--   * src/            no TRUNCATE / CREATE TRIGGER / ADD FOREIGN KEY call anywhere (the word "truncate" is only the CSS class);
--   * supabase/functions/  none (only the English words "truncated" / "references");
--   * live SECURITY INVOKER functions: two match the word "references" in text, none runs TRUNCATE / CREATE TRIGGER / ALTER TABLE;
--   * live cron jobs: 0 mention TRUNCATE; the one SECURITY DEFINER function with TRUNCATE is a trigger that BLOCKS truncating a table.
-- MAINTAIN (PostgreSQL 17: VACUUM, ANALYZE, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW and LOCK TABLE ... ACCESS EXCLUSIVE) IS held by
-- `authenticated` on 188 public tables and by `anon` on 142 (read with has_table_privilege on 2026-11-26; the information_schema grant views
-- do not list it, which is why an earlier version of this note wrongly said it was absent). It comes from Supabase's default privileges
-- for new tables. It is revoked from `authenticated` on the 121 tables below on PostgreSQL 17 and later; on older servers the keyword does
-- not exist and the step is skipped. Nothing that runs as postgres, supabase_admin or service_role is affected (they own the tables or
-- carry BYPASSRLS / their own grants). `anon` held every table privilege on 112 of the 121 tables (TRUNCATE included; app_config and
-- staff_loan_event held a subset, nine held none). A signed-out caller cannot reach them through the REST API (no TRUNCATE verb, and no
-- row policy names anon: measured, 0 policies for anon/public on these tables, 0 anon-readable views over them), so this is hygiene,
-- but it is the same default-privilege mistake: ALL table privileges are now revoked from anon on all 121 tables (added at review,
-- owner decision 2026-11-26). A signed-out call to a caller-rights SQL function that touches one of these tables used to return nothing
-- and now stops with "permission denied"; no signed-out screen does that.
--
-- TIER 1. 19 tables nothing outside a named seat reads or writes (traced screens, edge functions, SQL functions, views, cron):
--   resend_inbound_webhook_log, ai_query_log                          read: the four full-access seats; NO client write
--   lic602_alert, lic603_alert, lic625_alert                          read/insert/update: four full-access seats
--   insurance_alert                                                   read/update: four full-access seats
--   security_alert                                                    read/insert/update: security seats
--   ssn_access_log                                                    read: security seats; NO client write (written only by 7 SECURITY DEFINER functions)
--   impersonation_log                                                 read: security seats or the person who did the impersonating;
--                                                                     insert/update: only a person allowed to impersonate, on their OWN row
--                                                                     (start/stop/log_impersonation_page_view are SECURITY INVOKER and still work)
--   assessment_schedule, rcfe_assessment, mental_health_assessment,
--   dementia_assessment, heavy_care_assessment, placement_decision,
--   wrap_packet                                                       read/insert/update: can_access_pipeline() seats
--   pre_assessment, in_person_assessment, medical_assessment          the same, and read also for accounting_manager / "Documents" tab
--                                                                     (the /documents page generators read these three for those seats)
-- "Four full-access seats" = primary role app_manager, executive_director, office_manager or compliance_manager (Team Lead), or a
-- platform admin with no functional role: exactly the seats canAccess() lets into every page. "Security seats" = it_department,
-- app_manager, executive_director (canAccessSecurity). Nobody gets DELETE on a Tier 1 table. anon and PUBLIC lose everything.
--
-- WHAT STOPS WORKING FOR WHOM: a seat outside the lists above can no longer read these 19 tables. By the traced screens that is
-- nobody on a normal page. A signed-in person outside the seats who calls the REST API directly now gets zero rows / 42501.
--
-- Not claimed: dynamic SQL (EXECUTE format) inside functions is invisible to the function scan; edge functions use the service key.

-- ---------------------------------------------------------------------------------------------------------------------------
-- Seat tests. Built on batch_c_seat() (20261125211500). They read auth.uid(), never a client-supplied role.
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.can_read_people_admin_data()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager'], array[]::text[]);
$fn$;

create or replace function public.can_read_security_logs()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['it_department','app_manager','executive_director'], array[]::text[]);
$fn$;

create or replace function public.can_read_placement_assessment_documents()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.can_access_pipeline()
      or public.batch_c_seat(array['accounting_manager'], array['Documents']);
$fn$;

revoke all on function public.can_read_people_admin_data()                from public, anon;
revoke all on function public.can_read_security_logs()                    from public, anon;
revoke all on function public.can_read_placement_assessment_documents()   from public, anon;
grant execute on function public.can_read_people_admin_data()              to authenticated, service_role;
grant execute on function public.can_read_security_logs()                  to authenticated, service_role;
grant execute on function public.can_read_placement_assessment_documents() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- TIER 0: revoke TRUNCATE / REFERENCES / TRIGGER (and MAINTAIN on PostgreSQL 17+) from authenticated, and every table privilege from anon.
-- ---------------------------------------------------------------------------------------------------------------------------
do $t0$
declare
  t text;
  tables text[] := array[
    'accounting_customer', 'accounting_invoice', 'accounting_payment', 'activity_log', 'ai_knowledge', 'ai_query_log', 'app_config',
    'assessment_schedule', 'assignment', 'backfill_plan', 'bank_account', 'bank_payment_match', 'bank_statement_balance',
    'bank_transaction', 'bed', 'bed_lease_facility', 'billing_audit_log', 'billing_contact', 'billing_entity', 'billing_flag',
    'billing_flag_group', 'budget_alert', 'care_home', 'care_home_file', 'care_note', 'cash_allocation_rule', 'collection_case',
    'collection_effort', 'communication_attachment', 'communication_contact', 'communication_draft', 'communication_folder',
    'communication_message', 'communication_thread', 'communication_thread_folder', 'communication_thread_read_state',
    'dementia_assessment', 'disbursement_batch', 'disbursement_entry', 'document_template', 'expense_category', 'facility',
    'facility_association', 'facility_document', 'facility_insurance_policy', 'facility_lease', 'facility_lease_payment',
    'facility_maintenance', 'facility_service_contract', 'facility_utility_account', 'functional_assignment', 'health_flag',
    'heavy_care_assessment', 'holidays', 'impersonation_log', 'in_person_assessment', 'incident_report', 'income_pathway',
    'income_pathway_step', 'insurance_alert', 'insurance_policy', 'intercompany_reason', 'invoice_line_item',
    'invoice_pending_payment', 'invoice_sequence', 'kb_acknowledgment', 'lead', 'lic602_alert', 'lic602_record', 'lic603_alert',
    'lic603_record', 'lic625_alert', 'lic625_record', 'llc', 'llc_audit_log', 'llc_sender', 'medical_assessment', 'medication',
    'medication_log', 'mental_health_assessment', 'note_follow_up', 'overage_request', 'partner_facility',
    'pay_portal_client_error', 'payment_allocation', 'placement_decision', 'pni_payment', 'pre_assessment', 'rcfe_assessment',
    'resend_inbound_webhook_log', 'resident', 'resident_alert', 'resident_billing_flag', 'resident_document',
    'resident_health_flag', 'resident_hold_event', 'resident_income_pathway', 'resident_income_step', 'resident_note',
    'resident_stay', 'room', 'security_alert', 'ssn_access_log', 'staff', 'staff_loan_event', 'staff_role_assignment',
    'support_ticket', 'system_alert', 'task_reassignment_request', 'ticket_attachment', 'ticket_message', 'ticket_seen',
    'timecard', 'title22_condition', 'transaction_allocation', 'transport_driver', 'user_coverage', 'user_facility_access',
    'user_profile', 'vendor_rule', 'wrap_packet'];
  has_maintain boolean := current_setting('server_version_num')::int >= 170000;
begin
  foreach t in array tables loop
    if to_regclass('public.' || quote_ident(t)) is null then continue; end if;
    execute format('revoke truncate, references, trigger on table public.%I from authenticated', t);
    execute format('revoke all on table public.%I from anon', t);
    if has_maintain then
      execute format('revoke maintain on table public.%I from authenticated', t);
    end if;
  end loop;
end
$t0$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- TIER 1: replace each open policy with one policy per command. anon / PUBLIC lose everything.
-- ---------------------------------------------------------------------------------------------------------------------------
-- No client write at all: resend_inbound_webhook_log (edge function, service key), ai_query_log (edge function, service key),
-- ssn_access_log (SECURITY DEFINER functions).
drop policy if exists authenticated_all on public.resend_inbound_webhook_log;
create policy resend_inbound_webhook_log_select on public.resend_inbound_webhook_log for select to authenticated
  using ((select public.can_read_people_admin_data()));
revoke all on public.resend_inbound_webhook_log from public, anon;
revoke insert, update, delete on public.resend_inbound_webhook_log from authenticated;

drop policy if exists authenticated_all on public.ai_query_log;
create policy ai_query_log_select on public.ai_query_log for select to authenticated
  using ((select public.can_read_people_admin_data()));
revoke all on public.ai_query_log from public, anon;
revoke insert, update, delete on public.ai_query_log from authenticated;

drop policy if exists authenticated_all on public.ssn_access_log;
create policy ssn_access_log_select on public.ssn_access_log for select to authenticated
  using ((select public.can_read_security_logs()));
revoke all on public.ssn_access_log from public, anon;
revoke insert, update, delete on public.ssn_access_log from authenticated;

-- Licensing / insurance alerts: banner reads and dismisses (update); generate_compliance_alerts() is SECURITY INVOKER and inserts.
drop policy if exists lic602_alert_authenticated_all on public.lic602_alert;
create policy lic602_alert_select on public.lic602_alert for select to authenticated using ((select public.can_read_people_admin_data()));
create policy lic602_alert_insert on public.lic602_alert for insert to authenticated with check ((select public.can_read_people_admin_data()));
create policy lic602_alert_update on public.lic602_alert for update to authenticated
  using ((select public.can_read_people_admin_data())) with check ((select public.can_read_people_admin_data()));
revoke all on public.lic602_alert from public, anon;
revoke delete on public.lic602_alert from authenticated;

drop policy if exists lic603_alert_authenticated_all on public.lic603_alert;
create policy lic603_alert_select on public.lic603_alert for select to authenticated using ((select public.can_read_people_admin_data()));
create policy lic603_alert_insert on public.lic603_alert for insert to authenticated with check ((select public.can_read_people_admin_data()));
create policy lic603_alert_update on public.lic603_alert for update to authenticated
  using ((select public.can_read_people_admin_data())) with check ((select public.can_read_people_admin_data()));
revoke all on public.lic603_alert from public, anon;
revoke delete on public.lic603_alert from authenticated;

drop policy if exists lic625_alert_authenticated_all on public.lic625_alert;
create policy lic625_alert_select on public.lic625_alert for select to authenticated using ((select public.can_read_people_admin_data()));
create policy lic625_alert_insert on public.lic625_alert for insert to authenticated with check ((select public.can_read_people_admin_data()));
create policy lic625_alert_update on public.lic625_alert for update to authenticated
  using ((select public.can_read_people_admin_data())) with check ((select public.can_read_people_admin_data()));
revoke all on public.lic625_alert from public, anon;
revoke delete on public.lic625_alert from authenticated;

drop policy if exists insurance_alert_authenticated_all on public.insurance_alert;
create policy insurance_alert_select on public.insurance_alert for select to authenticated using ((select public.can_read_people_admin_data()));
create policy insurance_alert_update on public.insurance_alert for update to authenticated
  using ((select public.can_read_people_admin_data())) with check ((select public.can_read_people_admin_data()));
revoke all on public.insurance_alert from public, anon;
revoke insert, delete on public.insurance_alert from authenticated;

-- Security alerts: the /security-alerts page creates and updates them.
drop policy if exists security_alert_authenticated_all on public.security_alert;
create policy security_alert_select on public.security_alert for select to authenticated using ((select public.can_read_security_logs()));
create policy security_alert_insert on public.security_alert for insert to authenticated with check ((select public.can_read_security_logs()));
create policy security_alert_update on public.security_alert for update to authenticated
  using ((select public.can_read_security_logs())) with check ((select public.can_read_security_logs()));
revoke all on public.security_alert from public, anon;
revoke delete on public.security_alert from authenticated;

-- "View as" log. start/stop/log_impersonation_page_view are SECURITY INVOKER, so the caller must be able to write their own row.
-- INSERT ... RETURNING needs the new row to pass SELECT too: the actor can always read their own rows.
drop policy if exists authenticated_all on public.impersonation_log;
create policy impersonation_log_select on public.impersonation_log for select to authenticated
  using ((select public.can_read_security_logs()) or actor_user_id = (select auth.uid()));
create policy impersonation_log_insert on public.impersonation_log for insert to authenticated
  with check (actor_user_id = (select auth.uid()) and (select public._can_impersonate()));
create policy impersonation_log_update on public.impersonation_log for update to authenticated
  using (actor_user_id = (select auth.uid()) and (select public._can_impersonate()))
  with check (actor_user_id = (select auth.uid()) and (select public._can_impersonate()));
revoke all on public.impersonation_log from public, anon;
revoke delete on public.impersonation_log from authenticated;

-- Placement intake: pipeline seats only (+ the three the /documents generators read).
do $asm$
declare
  t text;
  pipeline_only text[] := array['assessment_schedule','rcfe_assessment','mental_health_assessment','dementia_assessment',
                                'heavy_care_assessment','placement_decision','wrap_packet'];
  docs_readable text[] := array['pre_assessment','in_person_assessment','medical_assessment'];
begin
  foreach t in array pipeline_only || docs_readable loop
    execute format('drop policy if exists authenticated_all on public.%I', t);
    execute format('revoke all on public.%I from public, anon', t);
    execute format('revoke delete on public.%I from authenticated', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.can_access_pipeline()))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.can_access_pipeline())) with check ((select public.can_access_pipeline()))', t || '_update', t);
  end loop;
  foreach t in array pipeline_only loop
    execute format('create policy %I on public.%I for select to authenticated using ((select public.can_access_pipeline()))', t || '_select', t);
  end loop;
  foreach t in array docs_readable loop
    execute format('create policy %I on public.%I for select to authenticated using ((select public.can_read_placement_assessment_documents()))', t || '_select', t);
  end loop;
end
$asm$;
