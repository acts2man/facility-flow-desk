-- Rollback for 20261204043000_maintenance_group_exec_office_manager.sql.
-- Puts the four functions back exactly as they were (bodies read from live on 2026-12-04, equal to
-- 20261203040000_overseer_portal_core.sql). Kept outside supabase/migrations on purpose.

create or replace function public.maintenance_members_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'members', coalesce((
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')),
      'email', up.email, 'is_primary', m.is_primary, 'active', m.active) order by m.is_primary desc, up.first_name)
    from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id), '[]'::jsonb));
end $$;

create or replace function public.maintenance_member_add(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if not exists (select 1 from public.user_profile where id = p_user_id and coalesce(is_active, false)) then
    return jsonb_build_object('ok', false, 'error', 'That login is not active.');
  end if;
  insert into public.maintenance_group_member (user_id, added_by) values (p_user_id, auth.uid())
  on conflict (user_id) do update set active = true, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_member_set_primary(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if not exists (select 1 from public.maintenance_group_member where user_id = p_user_id and active) then
    return jsonb_build_object('ok', false, 'error', 'Add this person to the Maintenance group first.');
  end if;
  update public.maintenance_group_member set is_primary = false, updated_at = now() where is_primary and user_id <> p_user_id;
  update public.maintenance_group_member set is_primary = true, updated_at = now() where user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.maintenance_member_remove(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if exists (select 1 from public.maintenance_group_member where user_id = p_user_id and active and is_primary) then
    return jsonb_build_object('ok', false, 'error', 'This person is the Primary. Make someone else the Primary first, then remove them.');
  end if;
  if (select count(*) from public.maintenance_group_member where active and user_id <> p_user_id) < 1 then
    return jsonb_build_object('ok', false, 'error', 'The Maintenance group needs at least one active member.');
  end if;
  update public.maintenance_group_member set active = false, updated_at = now() where user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.maintenance_members_list() from public, anon;
grant execute on function public.maintenance_members_list() to authenticated, service_role;
revoke all on function public.maintenance_member_add(uuid) from public, anon;
grant execute on function public.maintenance_member_add(uuid) to authenticated, service_role;
revoke all on function public.maintenance_member_set_primary(uuid) from public, anon;
grant execute on function public.maintenance_member_set_primary(uuid) to authenticated, service_role;
revoke all on function public.maintenance_member_remove(uuid) from public, anon;
grant execute on function public.maintenance_member_remove(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
