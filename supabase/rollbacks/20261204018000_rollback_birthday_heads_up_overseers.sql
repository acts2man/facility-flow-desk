-- Rollback for 20261204018000_birthday_heads_up_overseers.sql. Apply by hand; it is not in supabase/migrations on purpose.
-- Removes only what that migration added. The weekly birthday report, its RSC / Team Lead task, its trigger, its index,
-- its config keys and its cron job were never touched by the migration and are not touched here.

-- 1. stop the job (a no-op when it was never registered)
do $$
begin
  if to_regclass('cron.job') is not null and exists (select 1 from cron.job where jobname = 'birthday-heads-up-daily') then
    perform cron.unschedule('birthday-heads-up-daily');
  end if;
end $$;

-- 2. the generator and its helpers
drop function if exists public.generate_birthday_heads_up_tasks(boolean, date);
drop function if exists public.birthday_heads_up_lines(uuid, date);
drop function if exists public.birthday_heads_up_line(text, text, date, integer);
drop function if exists public.birthday_heads_up_homes(uuid);

-- 3. the once-per-week-per-person index
drop index if exists public.uq_task_birthday_heads_up_once;

-- Tasks already created are kept as history. To close the ones still open instead, run by hand:
--   update public.task set status = 'cancelled', closed_at = now()
--    where task_type = 'birthday_heads_up' and status in ('pending', 'rework');
