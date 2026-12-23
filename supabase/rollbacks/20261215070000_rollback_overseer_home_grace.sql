-- Rollback for 20261215070000_overseer_home_grace.sql. Outside supabase/migrations on purpose; run by hand only.
-- Puts the five responsibility functions back on overseer__my_homes(), restores overseer__my_homes() to the
-- current-homes rule, then removes the trigger, helper and table. The removal log rows are lost (they only drive the grace).
do $$
declare fn text; def text;
  fns text[] := array[
    'public.overseer__duty_homes(uuid)',
    'public.appointment_task_overseer(uuid)',
    'public.generate_past_due_timesheet_tasks(boolean,date,timestamp with time zone)',
    'public.birthday_heads_up_homes(uuid)',
    'public.overseer_tuesday_ranking()'];
begin
  foreach fn in array fns loop
    def := pg_get_functiondef(to_regprocedure(fn));
    execute replace(def, 'overseer__current_homes()', 'overseer__my_homes()');
  end loop;
end $$;

create or replace function public.overseer__my_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where u.user_id = auth.uid()
     or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~'))
$$;
revoke all on function public.overseer__my_homes() from public, anon, authenticated;
grant execute on function public.overseer__my_homes() to service_role;

drop trigger if exists user_facility_access_log_removal on public.user_facility_access;
drop function if exists public.user_facility_access_log_removal();
drop function if exists public.overseer__current_homes();
drop table if exists public.user_facility_access_removal;
notify pgrst, 'reload schema';
