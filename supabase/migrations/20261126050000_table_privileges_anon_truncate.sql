-- Table privileges: take the signed-out role (anon) off 30 tables, and take TRUNCATE off signed-in logins on 39.
--
-- WHY. Supabase's default privileges hand `anon` and `authenticated` every table privilege on every new table.
-- Row security then decides what a caller can see, but it is the ONLY thing standing there:
--   * 30 tables still carry ALL privileges for `anon` (the public key in every browser). Each has row security ON and
--     no policy for anon, so anon reads 0 rows today (measured live 2026-11-26) - a grant that does nothing today and
--     becomes a hole the day someone adds one loose policy. finance_access_grant has one policy for PUBLIC, `is_exec()`,
--     which is false for anon.
--   * 39 relations let `authenticated` run TRUNCATE. Row security does NOT apply to TRUNCATE, so a policy cannot stop it.
--
-- WHAT THIS CHANGES FOR PEOPLE: nothing they can do today. Verified (see the PR): every public page (/pay, /pay-pni,
-- /enroll, timesheet links) goes through an edge function that uses the service-role key (which holds its own grants
-- and bypasses row security); the receipt link needs a login and runs SECURITY DEFINER functions; no function in
-- public runs TRUNCATE.
--
-- SCOPE, deliberately narrow:
--   * anon: every privilege revoked on the 30 listed tables (and PUBLIC, which holds none - a no-op that keeps it so).
--   * authenticated: TRUNCATE only, on the 39 listed relations (the 38 tables + view bed_lease_monthly_owed).
--     REFERENCES / TRIGGER are NOT touched here (separate decision).
--   * service_role and postgres are not touched. No policy, no RLS setting, no function and no other table changes.
--   * Default privileges are NOT changed here (so a table created later still starts open; section 0B's guard covers
--     new migrations). That is a separate, owner-level change.
--
-- ROLLBACK (re-grant exactly what was held):
--   grant all on table <the 30 anon tables> to anon;
--   grant truncate on table <the 39 relations> to authenticated;

revoke all privileges on table
  public.accounting_exception,
  public.admin_personnel,
  public.bank_statement_document,
  public.billing_org,
  public.billing_profile,
  public.check_register,
  public.collection_payment_plan,
  public.collections_cadence,
  public.collections_cadence_history,
  public.collections_followup_rule,
  public.collections_reminder_log,
  public.collections_worklist_item,
  public.contractor_payment,
  public.credential_access_log,
  public.email_delivery_event,
  public.finance_access_grant,
  public.invoice_delivery_log,
  public.kb_article,
  public.kb_category,
  public.payer_alias,
  public.payout_check_list_dispatch,
  public.service_day_shortfall,
  public.stripe_webhook_event,
  public.task,
  public.task_comment,
  public.task_event,
  public.timesheet_link_dispatch,
  public.timesheet_link_run,
  public.vendor,
  public.vendor_tax_id_legacy_backup_20260904
from anon, public;

revoke truncate on table
  public.accounting_exception,
  public.admin_personnel,
  public.bank_statement_document,
  public.bed_lease_monthly_owed,
  public.billing_org,
  public.billing_profile,
  public.check_register,
  public.collection_payment_plan,
  public.collections_cadence,
  public.collections_cadence_history,
  public.collections_followup_rule,
  public.collections_reminder_log,
  public.collections_worklist_item,
  public.contractor_payment,
  public.credential_access_log,
  public.email_delivery_event,
  public.facility_license,
  public.facility_licensing_allegation,
  public.facility_licensing_deficiency,
  public.facility_licensing_penalty,
  public.facility_licensing_visit,
  public.finance_access_grant,
  public.invoice_delivery_log,
  public.kb_article,
  public.kb_category,
  public.payer_alias,
  public.payout_check_list_dispatch,
  public.service_day_shortfall,
  public.staff_loan,
  public.staff_loan_installment,
  public.stripe_webhook_event,
  public.task,
  public.task_comment,
  public.task_event,
  public.timesheet_link,
  public.timesheet_link_dispatch,
  public.timesheet_link_run,
  public.vendor,
  public.vendor_tax_id_legacy_backup_20260904
from authenticated;

-- Fail the whole migration (nothing applied) if either revoke did not take effect on the listed objects.
do $$
declare v_bad text;
begin
  select string_agg(c.relname, ', ') into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('accounting_exception','admin_personnel','bank_statement_document','billing_org','billing_profile',
       'check_register','collection_payment_plan','collections_cadence','collections_cadence_history',
       'collections_followup_rule','collections_reminder_log','collections_worklist_item','contractor_payment',
       'credential_access_log','email_delivery_event','finance_access_grant','invoice_delivery_log','kb_article',
       'kb_category','payer_alias','payout_check_list_dispatch','service_day_shortfall','stripe_webhook_event','task',
       'task_comment','task_event','timesheet_link_dispatch','timesheet_link_run','vendor',
       'vendor_tax_id_legacy_backup_20260904')
     and exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
                  where has_table_privilege('anon', c.oid, p));
  if v_bad is not null then raise exception 'anon still holds privileges on: %', v_bad; end if;

  select string_agg(c.relname, ', ') into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('accounting_exception','admin_personnel','bank_statement_document','bed_lease_monthly_owed',
       'billing_org','billing_profile','check_register','collection_payment_plan','collections_cadence',
       'collections_cadence_history','collections_followup_rule','collections_reminder_log','collections_worklist_item',
       'contractor_payment','credential_access_log','email_delivery_event','facility_license',
       'facility_licensing_allegation','facility_licensing_deficiency','facility_licensing_penalty',
       'facility_licensing_visit','finance_access_grant','invoice_delivery_log','kb_article','kb_category','payer_alias',
       'payout_check_list_dispatch','service_day_shortfall','staff_loan','staff_loan_installment','stripe_webhook_event',
       'task','task_comment','task_event','timesheet_link','timesheet_link_dispatch','timesheet_link_run','vendor',
       'vendor_tax_id_legacy_backup_20260904')
     and has_table_privilege('authenticated', c.oid, 'TRUNCATE');
  if v_bad is not null then raise exception 'authenticated can still TRUNCATE: %', v_bad; end if;
end $$;
