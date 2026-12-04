-- Maintenance group: executive directors and the office manager can see and change it.
--
-- Who may change the group (add a member, make a member the Primary, remove a member) was
-- public.is_role_admin() only: a platform admin, or an app_manager. This adds two more seats, by ROLE:
-- executive_director and office_manager (the exact role values, read from live functional_assignment on 2026-12-04).
-- Nothing else changes: no table, no grant, no other role, and none of the rules inside the three functions
-- (the Primary cannot be removed, the group keeps at least one active member, exactly one active Primary).
--
-- Reuse: the role is read with the existing public.overseer__role() (the person's first functional role, normalised),
-- the same helper the rest of the overseer portal uses. No new helper is created, and public.is_role_admin() is NOT
-- widened (it also guards who may change roles and emails, which this must not touch).
--
-- Seeing the list: executive_director is already in overseer__is_leadership(), so it can already read the list.
-- office_manager is not, so maintenance_members_list() gets one more condition for office_manager ONLY. Widening
-- overseer__is_leadership() was rejected on purpose: it also opens the walkthrough lists, the repair queue and every home
-- to whoever is in it. home_director and compliance_manager keep exactly what they have (they see the list, they cannot
-- change it).
--
-- Rollback: supabase/rollbacks/20261204043000_rollback_maintenance_group_exec_office_manager.sql

create or replace function public.maintenance_members_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member() or public.overseer__role() = 'office_manager') then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'members', coalesce((
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')),
      'email', up.email, 'is_primary', m.is_primary, 'active', m.active) order by m.is_primary desc, up.first_name)
    from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id), '[]'::jsonb));
end $$;

create or replace function public.maintenance_member_add(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_role_admin() or public.overseer__role() in ('executive_director', 'office_manager')) then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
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
  if not (public.is_role_admin() or public.overseer__role() in ('executive_director', 'office_manager')) then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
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
  if not (public.is_role_admin() or public.overseer__role() in ('executive_director', 'office_manager')) then raise exception 'Only an administrator can change this.' using errcode = '42501'; end if;
  if exists (select 1 from public.maintenance_group_member where user_id = p_user_id and active and is_primary) then
    return jsonb_build_object('ok', false, 'error', 'This person is the Primary. Make someone else the Primary first, then remove them.');
  end if;
  if (select count(*) from public.maintenance_group_member where active and user_id <> p_user_id) < 1 then
    return jsonb_build_object('ok', false, 'error', 'The Maintenance group needs at least one active member.');
  end if;
  update public.maintenance_group_member set active = false, updated_at = now() where user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

-- Same grants as live today: signed-in callers only, never anon or PUBLIC.
revoke all on function public.maintenance_members_list() from public, anon;
grant execute on function public.maintenance_members_list() to authenticated, service_role;
revoke all on function public.maintenance_member_add(uuid) from public, anon;
grant execute on function public.maintenance_member_add(uuid) to authenticated, service_role;
revoke all on function public.maintenance_member_set_primary(uuid) from public, anon;
grant execute on function public.maintenance_member_set_primary(uuid) to authenticated, service_role;
revoke all on function public.maintenance_member_remove(uuid) from public, anon;
grant execute on function public.maintenance_member_remove(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
