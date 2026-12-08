-- LIVE PROOF, PART 1 of 3 (runs BEFORE the migration text, in the same single transaction). ALWAYS ROLLED BACK. NOT RUN YET.
--
-- Do not run this file by itself. assemble_live.sh joins   10_live_before.sql + the migration file byte for byte + 11_live_checks.sql
-- into ONE batch. The last statement of 11_live_checks.sql is a RAISE EXCEPTION, so everything the batch did (the migration, the
-- switch turned on inside the batch, the alerts the engine wrote) is rolled back and the report comes back as the error text.
-- Afterwards run 12_live_leftover_check.sql (read only) and compare it with the same query run BEFORE.
--
-- WHAT THIS PART DOES: reads only. It stores a "before" picture of everything the engine must NOT change, as counts and
-- order-independent digests (never names, e-mail addresses or alert text).
-- Output rule for the whole proof: counts, home numbers and PASS/FAIL only. No resident name, no login e-mail.

create temp table zz_snap (phase text, tbl text, n bigint, h numeric);

create or replace function pg_temp.dg(p_phase text) returns void language plpgsql as $f$
declare t text;
begin
  foreach t in array array[
    -- the money tables (nothing here may change)
    'accounting_invoice','accounting_payment','billing_profile','payer_alias','invoice_line_item','collection_case','collection_effort',
    'intercompany_transfer','check_register','contractor_payment','billing_audit_log','payment_allocation',
    -- everything else the engine reads or could be suspected of touching
    'task','task_event','communication_thread','communication_message','user_profile','functional_assignment','facility',
    'user_facility_access','walkthrough','mar_check','scorecard','holidays'] loop
    execute format('insert into zz_snap select %L, %L, count(*), coalesce(sum(hashtextextended(x::text, 0)::numeric), 0) from public.%I x', p_phase, t, t);
  end loop;
  -- overseer_rule without the one row the migration adds
  insert into zz_snap select p_phase, 'overseer_rule(other keys)', count(*), coalesce(sum(hashtextextended(x::text, 0)::numeric), 0)
    from public.overseer_rule x where x.key <> 'duty_alerts_enabled';
end $f$;

select pg_temp.dg('before');

-- every system_alert row that exists now, by id and digest: the engine may add rows and may never change or remove one of these
create temp table zz_alert_before as select a.id, hashtextextended(a::text, 0) as h from public.system_alert a;

create temp table zz_misc_before as select
  (select count(*) from cron.job) as cron_jobs,
  (select count(*) from public.system_alert) as alerts,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'overseer\_\_duty\_%' or p.proname = 'overseer_duty_engine')) as engine_functions,
  (select count(*) from public.overseer_rule where key = 'duty_alerts_enabled') as switch_rows;
