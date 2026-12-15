-- Run after the migration is applied a SECOND time (and the cron job was switched on by the owner in between).
\set ON_ERROR_STOP on
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'birthday-heads-up-daily' and active) then
    raise exception 'FAIL: re-applying the migration switched the owner''s cron job back off';
  end if;
  if (select count(*) from cron.job where jobname = 'birthday-heads-up-daily') <> 1 then raise exception 'FAIL: duplicate cron job'; end if;
  if (select count(*) from public.task where task_type = 'birthday_heads_up' and title <> 'contrived') <> 3 then raise exception 'FAIL: re-applying changed the tasks'; end if;
  raise notice 'PASS: migration applied twice: cron job still on and single, tasks untouched';
end $$;
