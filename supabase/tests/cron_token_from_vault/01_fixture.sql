-- Throwaway-cluster fixture for the cron_token_from_vault migration. Nothing here touches the live database.
--
-- Stand-ins for the three extensions the migration relies on (pg_cron, supabase_vault, pg_net) and the five
-- hand-created jobs it rewrites, with the command text they have on live (token replaced by a MADE-UP value).
-- Before the migration runs, every original command is executed once so the behaviour test can compare
-- what each job sent BEFORE with what it sends AFTER.
--
-- The tokens in this file are fake. The real one is never written to a test, a log or a report.

create schema cron;
create table cron.job (
  jobid    bigserial primary key,
  jobname  text unique,
  schedule text not null default '* * * * *',
  command  text not null,
  active   boolean not null default true
);
-- Same call shape as pg_cron's cron.alter_job (the migration uses named arguments job_id and command).
create function cron.alter_job(job_id bigint, schedule text default null, command text default null,
                               database text default null, username text default null, active boolean default null)
returns void language sql as $$
  update cron.job set command  = coalesce(alter_job.command, job.command),
                      schedule = coalesce(alter_job.schedule, job.schedule),
                      active   = coalesce(alter_job.active, job.active)
   where jobid = job_id;
$$;

create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);

-- Records every call a job command makes, so before/after can be compared.
create schema net;
create table net.calls (id bigserial primary key, phase text, jobname text, url text, headers jsonb, body jsonb);
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
                              headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
                              timeout_milliseconds integer default 5000)
returns bigint language plpgsql as $$
begin
  insert into net.calls (phase, jobname, url, headers, body)
  values (current_setting('app.phase', true), current_setting('app.job', true), url, headers, body);
  return 1;
end $$;

insert into vault.decrypted_secrets values
  ('timesheet_cron_token', 'tsk_00000000000000000000000000000000fake'),
  ('service_role_key',     'fake-service-role-key-for-tests');

-- The five jobs, exactly as live has them (token literal replaced by the made-up value above).
insert into cron.job (jobid, jobname, schedule, command) values
 (6,  'issue-timesheet-links-hourly',  '0 * * * *',
  $c$SELECT net.http_post(
  url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/issue-timesheet-links',
  headers := '{"Content-Type":"application/json"}'::jsonb,
  body := '{"cron_token":"tsk_00000000000000000000000000000000fake"}'::jsonb)$c$),
 (7,  'send-timesheet-reminders-5min', '*/5 * * * *',
  $c$SELECT net.http_post(
  url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-timesheet-reminders',
  headers := '{"Content-Type":"application/json"}'::jsonb,
  body := '{"cron_token":"tsk_00000000000000000000000000000000fake"}'::jsonb)$c$),
 (8,  'drain-period-recaps',           '*/2 * * * *',
  $c$SELECT net.http_post(
  url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/send-period-recaps',
  headers := '{"Content-Type":"application/json"}'::jsonb,
  body := '{"action":"drain","cron_token":"tsk_00000000000000000000000000000000fake"}'::jsonb)$c$),
 (10, 'task-reminder-sweep-daily',     '0 15 * * *',
  $c$SELECT net.http_post(
  url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/task-reminder-sweep',
  headers := '{"Content-Type":"application/json"}'::jsonb,
  body := '{"cron_token":"tsk_00000000000000000000000000000000fake"}'::jsonb)$c$),
 (15, 'deactivate-paid-payment-links-10min', '*/10 * * * *',
  $c$SELECT net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/deactivate-paid-payment-links',
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='service_role_key')),
      body := '{"cron_token":"tsk_00000000000000000000000000000000fake"}'::jsonb)$c$),
 -- A job the migration must NOT touch.
 (38, 'unrelated-job', '50 15 * * *', $c$select 1$c$);

-- Run every ORIGINAL command once and record what it sent.
do $$
declare r record;
begin
  perform set_config('app.phase', 'before', false);
  for r in select jobname, command from cron.job where jobid <> 38 order by jobid loop
    perform set_config('app.job', r.jobname, false);
    execute r.command;
  end loop;
end $$;
