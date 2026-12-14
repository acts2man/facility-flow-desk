-- LEFTOVER CHECK (read only). Run it BEFORE and AFTER the rolled-back live proof; the two answers must be identical, with one
-- known exception: cron.jobid_seq moves by one if the migration's cron.schedule call ran, and a sequence does not roll back.
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'overseer\_\_duty\_%' or p.proname = 'overseer_duty_engine')) as engine_functions,
  (select count(*) from public.overseer_rule where key = 'duty_alerts_enabled')                                   as switch_rows,
  (select count(*) from cron.job where jobname = 'overseer-duty-engine-daily')                                    as engine_cron_jobs,
  (select count(*) from cron.job)                                                                                 as all_cron_jobs,
  (select count(*) from public.system_alert)                                                                      as system_alerts,
  (select count(*) from public.system_alert where alert_domain = 'overseer_duty')                                 as engine_alerts,
  (select count(*) from public.task)                                                                              as all_tasks,
  (select count(*) from public.communication_message)                                                             as messages,
  (select last_value from cron.jobid_seq)                                                                         as cron_jobid_sequence,
  (select max(version) from supabase_migrations.schema_migrations)                                                as ledger_max_version;
