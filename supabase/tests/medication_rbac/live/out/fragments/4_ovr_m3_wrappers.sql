-- Granted wrappers: a policy expression runs with the CALLER's privileges, so it can only call functions the caller may execute.
create or replace function public.overseer_lock_applies() returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__is_overseer() $$;

create or replace function public.overseer_home_facility_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__home_ok(p_facility) $$;

create or replace function public.overseer_home_room_ok(p_room uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.room rm where rm.id = p_room and public.overseer__home_ok(rm.facility_id))
$$;

do $grants$
declare f text;
begin
  foreach f in array array['overseer_lock_applies()', 'overseer_home_facility_ok(uuid)', 'overseer_home_room_ok(uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $grants$;

-- The same revokes written out function by function (the loop above does the same work; these literal lines are what the
-- definer-grant guard reads).
revoke all on function public.overseer_lock_applies() from public, anon;
grant execute on function public.overseer_lock_applies() to authenticated, service_role;
revoke all on function public.overseer_home_facility_ok(uuid) from public, anon;
grant execute on function public.overseer_home_facility_ok(uuid) to authenticated, service_role;
revoke all on function public.overseer_home_room_ok(uuid) from public, anon;
grant execute on function public.overseer_home_room_ok(uuid) to authenticated, service_role;


