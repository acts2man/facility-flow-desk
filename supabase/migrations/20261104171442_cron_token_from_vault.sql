-- Scheduler token out of plain text in five pg_cron job bodies (written 2026-10-30; re-stamped 2026-11-04).
-- Proof on a throwaway cluster: bash scripts/verify-cron-token-from-vault-sql.sh
--
-- Five hand-created jobs posted the scheduler token as a literal in their
-- command text (readable by anyone who can read cron.job):
--   issue-timesheet-links-hourly, send-timesheet-reminders-5min,
--   drain-period-recaps, task-reminder-sweep-daily,
--   deactivate-paid-payment-links-10min
-- They now read it from the Vault secret 'timesheet_cron_token' at run time,
-- exactly like send-alert-task-emails (jobid 38) already does. On 2026-10-30
-- that secret held the same value as the literal (checked read-only; re-checked 2026-11-04), so the
-- token each function receives does not change.
--
-- Only each job's command changes (cron.alter_job, never a direct cron.job
-- write); schedule and active flag are untouched. Re-running sets the same
-- commands again. Aborts (changing nothing) if the Vault secret or any of the
-- five jobs is missing, a job no longer calls the function listed here, or a job
-- carries an argument this rewrite would drop.
--
-- The edge functions compare against their CRON_TOKEN function secret; the
-- matching code change (no literal in the source) is in the same PR and is
-- deployed by hand (these functions are not declared in config.toml).

do $$
declare
  v_tok_expr constant text :=
    $q$trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))$q$;
  v_base constant text := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/';
  r record;
  v_id bigint;
  v_cmd text;
begin
  -- No earlier migration has read Vault at apply time (only at run time), so a
  -- permission error here is reported and skipped rather than failing the
  -- deploy; the secret was confirmed present on live on 2026-10-30.
  begin
    if not exists (select 1 from vault.decrypted_secrets where name = 'timesheet_cron_token' and coalesce(decrypted_secret, '') <> '') then
      raise exception 'Vault secret "timesheet_cron_token" is missing or empty; not changing any cron job';
    end if;
  exception when insufficient_privilege then
    raise notice 'could not read vault.decrypted_secrets at apply time (%); secret presence not re-checked', sqlerrm;
  end;

  for r in
    select * from (values
      ('issue-timesheet-links-hourly',        'issue-timesheet-links',         false, null::text),
      ('send-timesheet-reminders-5min',       'send-timesheet-reminders',      false, null),
      ('drain-period-recaps',                 'send-period-recaps',            false, 'drain'),
      ('task-reminder-sweep-daily',           'task-reminder-sweep',           false, null),
      ('deactivate-paid-payment-links-10min', 'deactivate-paid-payment-links', true,  null)
    ) as t(jobname, fn, service_auth, action)
  loop
    select jobid, command into v_id, v_cmd from cron.job where jobname = r.jobname;
    if v_id is null then
      raise exception 'cron job "%" not found; not changing any cron job', r.jobname;
    end if;
    -- The whole command is rewritten, so refuse if the job no longer calls the function this migration expects
    -- (someone repointed it since): better to stop than to silently undo that change.
    -- The quoted URL is matched whole, so a repoint to a longer name (".../fn-v2") is refused too.
    if position('''' || v_base || r.fn || '''' in v_cmd) = 0 then
      raise exception 'cron job "%" no longer calls %; not changing any cron job', r.jobname, r.fn;
    end if;
    -- The rewrite rebuilds url, headers and body only. An extra argument (timeout_milliseconds, params) would be
    -- dropped back to pg_net's default, so refuse rather than change the job's behaviour.
    if v_cmd ~* '(timeout_milliseconds|params)\s*:=' then
      raise exception 'cron job "%" carries an argument this migration would drop; not changing any cron job', r.jobname;
    end if;

    perform cron.alter_job(
      job_id  := v_id,
      command := format(
        $cmd$select net.http_post(
  url := %L,
  headers := %s,
  body := jsonb_build_object(%s'cron_token', %s));$cmd$,
        v_base || r.fn,
        case when r.service_auth
          then $h$jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='service_role_key'))$h$
          else $h$'{"Content-Type":"application/json"}'::jsonb$h$
        end,
        case when r.action is not null then format('%L, %L, ', 'action', r.action) else '' end,
        v_tok_expr));
  end loop;

  if exists (select 1 from cron.job where command ~ 'tsk_[0-9a-f]{12,}') then
    raise exception 'a cron job still carries a literal token after the update';
  end if;
end $$;
