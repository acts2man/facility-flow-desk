-- LEFTOVER CHECK (read only). Run it BEFORE and AFTER the rolled-back live proof; the two answers must be identical, with one
-- known exception: the cron job-id sequence (cron.jobid_seq) moves by one if the migration's cron.schedule call ran, and a
-- sequence does not roll back. That is the only irreversible trace; nothing else may differ.
select
  to_regclass('public.uq_task_birthday_heads_up_once') is null                                         as no_heads_up_index,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'birthday\_heads\_up%')                              as heads_up_helper_functions,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'generate_birthday_heads_up_tasks')                     as heads_up_generator,
  (select count(*) from cron.job where jobname = 'birthday-heads-up-daily')                            as heads_up_cron_jobs,
  (select count(*) from public.task where task_type = 'birthday_heads_up')                             as heads_up_tasks,
  (select count(*) from public.task where task_type = 'birthday_report')                               as report_tasks,
  (select count(*) from public.task)                                                                   as all_tasks,
  (select count(*) from public.task_event)                                                             as task_events,
  (select count(*) from public.system_alert)                                                           as system_alerts,
  (select count(*) from public.communication_thread)                                                   as threads,
  (select count(*) from public.communication_message)                                                  as messages,
  (select count(*) from cron.job)                                                                      as all_cron_jobs,
  (select last_value from cron.jobid_seq)                                                              as cron_jobid_sequence,
  (select max(version) from supabase_migrations.schema_migrations)                                    as ledger_max_version;
