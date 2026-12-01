-- Run on a throwaway cluster by scripts/verify-table-privileges-sql.sh (never on live).
-- Fixture mimics Supabase: default privileges give anon/authenticated/service_role everything on new tables.
\set ON_ERROR_STOP on
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
do $$ declare t text; begin
  foreach t in array array['accounting_exception','admin_personnel','bank_statement_document','billing_org','billing_profile','check_register','collection_payment_plan','collections_cadence','collections_cadence_history','collections_followup_rule','collections_reminder_log','collections_worklist_item','contractor_payment','credential_access_log','email_delivery_event','finance_access_grant','invoice_delivery_log','kb_article','kb_category','payer_alias','payout_check_list_dispatch','service_day_shortfall','stripe_webhook_event','task','task_comment','task_event','timesheet_link_dispatch','timesheet_link_run','vendor','vendor_tax_id_legacy_backup_20260904','facility_license','facility_licensing_allegation','facility_licensing_deficiency','facility_licensing_penalty','facility_licensing_visit','staff_loan','staff_loan_installment','timesheet_link','untouched_table']
  loop execute format('create table public.%I (id int primary key, v text)', t); execute format('insert into public.%I values (1,''x'')', t); end loop;
end $$;
create view public.bed_lease_monthly_owed as select * from public.task;
grant all on public.bed_lease_monthly_owed to anon, authenticated, service_role;
\i supabase/migrations/20261126050000_table_privileges_anon_truncate.sql
-- Assertions
do $$ declare n int; begin
  select count(*) into n from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','v') and c.relname<>'untouched_table'
     and exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p where has_table_privilege('anon', c.oid, p))
     and c.relname<>'bed_lease_monthly_owed' and c.relname not in ('facility_license','facility_licensing_allegation','facility_licensing_deficiency','facility_licensing_penalty','facility_licensing_visit','staff_loan','staff_loan_installment','timesheet_link');
  if n=0 then raise notice 'PASS anon holds nothing on the 30 listed tables'; else raise notice 'FAIL anon still holds on % tables', n; end if;
  -- authenticated keeps everything except TRUNCATE
  if has_table_privilege('authenticated','public.task','SELECT') and has_table_privilege('authenticated','public.task','INSERT') and has_table_privilege('authenticated','public.task','UPDATE') and has_table_privilege('authenticated','public.task','DELETE')
     and not has_table_privilege('authenticated','public.task','TRUNCATE') then raise notice 'PASS authenticated keeps SELECT/INSERT/UPDATE/DELETE, loses TRUNCATE (task)'; else raise notice 'FAIL authenticated privileges on task'; end if;
  if not has_table_privilege('authenticated','public.bed_lease_monthly_owed','TRUNCATE') and has_table_privilege('authenticated','public.bed_lease_monthly_owed','SELECT') then raise notice 'PASS view loses TRUNCATE, keeps SELECT'; else raise notice 'FAIL view'; end if;
  if has_table_privilege('authenticated','public.facility_license','SELECT') and not has_table_privilege('authenticated','public.facility_license','TRUNCATE') and has_table_privilege('anon','public.facility_license','SELECT') then raise notice 'PASS anon-not-listed table (facility_license) keeps its anon grant: only authenticated TRUNCATE changed (fixture only; live anon has none)'; else raise notice 'FAIL facility_license scope'; end if;
  -- service_role untouched
  if has_table_privilege('service_role','public.billing_profile','SELECT') and has_table_privilege('service_role','public.billing_profile','INSERT') and has_table_privilege('service_role','public.billing_profile','TRUNCATE') then raise notice 'PASS service_role untouched'; else raise notice 'FAIL service_role'; end if;
  -- untouched table keeps everything
  if has_table_privilege('anon','public.untouched_table','SELECT') and has_table_privilege('authenticated','public.untouched_table','TRUNCATE') then raise notice 'PASS table outside the list is untouched'; else raise notice 'FAIL untouched table'; end if;
end $$;
-- Behaviour: signed-out and signed-in calls
set role anon;
do $$ begin perform 1 from public.task; raise notice 'FAIL anon can still select task'; exception when insufficient_privilege then raise notice 'PASS anon SELECT on task refused (42501)'; end $$;
reset role; set role authenticated;
do $$ begin truncate public.vendor; raise notice 'FAIL authenticated could TRUNCATE vendor'; exception when insufficient_privilege then raise notice 'PASS authenticated TRUNCATE on vendor refused (42501)'; end $$;
do $$ declare n int; begin select count(*) into n from public.vendor; update public.vendor set v='y'; if n=1 then raise notice 'PASS authenticated still reads and updates vendor'; else raise notice 'FAIL'; end if; end $$;
reset role; set role service_role;
do $$ declare n int; begin select count(*) into n from public.billing_profile; if n=1 then raise notice 'PASS service_role still reads billing_profile'; else raise notice 'FAIL'; end if; end $$;
reset role;
-- Idempotent: running it twice is safe
\i supabase/migrations/20261126050000_table_privileges_anon_truncate.sql
do $$ begin raise notice 'PASS migration is idempotent (second run raised nothing)'; end $$;
