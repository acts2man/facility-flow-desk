-- Rollback for 20261212168000_overseer_cover.sql. Run by hand, only on the owner's go. NOT a migration (it lives outside supabase/migrations).
--
-- Puts the five edited functions back to the exact bodies that were live on 2026-12-12 (the migration refuses to run on anything else,
-- and this file checks its own result against the same md5s), then removes the cover functions and the overseer_cover table.
-- The paired user_coverage rows that overseer_cover_set wrote are removed too (they exist only because of a cover); user_coverage rows
-- written any other way are left alone. A cover that is open at the moment of rollback simply stops: nobody is left with extra access.

begin;

-- 1. the five functions, as they were
create or replace function public.overseer__home_ok(p_facility uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select p_facility is not null and p_facility in (select public.overseer__my_homes())
$function$;

create or replace function public.overseer_can_access_resident(p_resident text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__my_homes()))
$function$;

create or replace function public.overseer_schedule_homes()
 returns uuid[]
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case when public.overseer__is_overseer()
              then coalesce(array(select public.overseer__my_homes()), '{}'::uuid[])
              else '{}'::uuid[] end
$function$;

create or replace function public.overseer_portal_my_access()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid(); v_over boolean; v_lead boolean; v_member boolean; v_primary boolean; v_homes jsonb;
begin
  if v_uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  v_over := public.overseer__is_overseer();
  v_lead := public.overseer__is_leadership();
  select true, coalesce(bool_or(m.is_primary), false) into v_member, v_primary
    from public.maintenance_group_member m where m.user_id = v_uid and m.active having count(*) > 0;
  v_member := coalesce(v_member, false); v_primary := coalesce(v_primary, false);
  if v_lead then
    select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
      'name', regexp_replace(f.name, '^#\d+\s*', '')) order by f.home_number::int), '[]'::jsonb) into v_homes
      from public.facility f where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$';
  elsif v_over then
    select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
      'name', regexp_replace(f.name, '^#\d+\s*', '')) order by f.home_number::int), '[]'::jsonb) into v_homes
      from public.facility f where f.id in (select public.overseer__my_homes()) and f.home_number ~ '^\d+$';
  else
    v_homes := '[]'::jsonb;
  end if;
  return jsonb_build_object('ok', true, 'is_overseer', v_over, 'is_leadership', v_lead,
    'is_maintenance_member', v_member, 'is_primary', v_primary,
    'portal_open', public.overseer__portal_open(),
    'portal_opens_on', public.overseer__setting('portal_opens_on'),
    'holding_message', public.overseer__setting('holding_message'),
    'practice_access', v_over and public.overseer__practice_ok(),
    'resident_pages_open', coalesce(public.overseer__setting('resident_pages_open'), 'false') = 'true',
    'homes', v_homes,
    'settings', jsonb_build_object('route_to_home_admin_enabled', coalesce(public.overseer__setting('route_to_home_admin_enabled'), 'false') = 'true'));
end $function$;

create or replace function public.overseer_today(p_facility_id uuid DEFAULT NULL::uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare v_over boolean := public.overseer__is_overseer(); v_lead boolean := public.overseer__is_leadership(); v_today date := public.overseer__today();
        v_ws date := public.overseer__week_start(public.overseer__today()); v_open boolean := public.overseer__portal_open();
begin
  if not (v_over or v_lead) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_facility_id is not null and not (v_lead or public.overseer__home_ok(p_facility_id)) then
    raise exception 'This home is not assigned to you.' using errcode = '42501';
  end if;
  if v_over and not v_open then
    return jsonb_build_object('ok', true, 'today', v_today, 'portal_open', false, 'homes', '[]'::jsonb,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('title', i.label, 'category', i.category, 'urgent', a.urgent, 'is_practice', true, 'status', 'practice'))
         from public.walkthrough w join public.walkthrough_answer a on a.walkthrough_id = w.id join public.walkthrough_item i on i.id = a.item_id
         where w.overseer_id = auth.uid() and w.is_practice and w.status = 'submitted' and a.status in ('needs_attention', 'not_met')), '[]'::jsonb));
  end if;
  return jsonb_build_object('ok', true, 'today', v_today, 'portal_open', v_open,
    'homes', coalesce((
      select jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number, 'name', regexp_replace(f.name, '^#\d+\s*', ''),
        'walkthrough', coalesce((select jsonb_build_object('id', w.id, 'status', w.status, 'week_start', w.week_start)
            from public.walkthrough w where w.facility_id = f.id and w.week_start = v_ws and w.status <> 'cancelled'
              and (v_lead or w.overseer_id = auth.uid()) order by w.created_at desc limit 1),
          jsonb_build_object('id', null, 'status', 'none', 'week_start', v_ws)),
        'open_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
            and t.status in ('pending', 'rework', 'submitted') and (v_lead or t.assigned_to = auth.uid())),
        'overdue_tasks', (select count(*) from public.task t where t.task_type = 'walkthrough_item' and t.facility_id = f.id
            and t.status in ('pending', 'rework') and t.due_date < v_today and (v_lead or t.assigned_to = auth.uid())))
        order by f.home_number::int)
      from public.facility f
      where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
        and (p_facility_id is null or f.id = p_facility_id)
        and (v_lead or f.id in (select public.overseer__my_homes()))), '[]'::jsonb),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'category', i.category, 'due_date', t.due_date,
        'urgent', coalesce(a.urgent, false), 'status', t.status, 'facility_id', t.facility_id, 'home_number', f.home_number, 'is_practice', false)
        order by t.due_date, t.created_at)
      from public.task t
      join public.walkthrough_answer a on a.task_id = t.id
      join public.walkthrough_item i on i.id = a.item_id
      join public.facility f on f.id = t.facility_id
      where t.task_type = 'walkthrough_item' and t.status in ('pending', 'rework', 'submitted')
        and (p_facility_id is null or t.facility_id = p_facility_id)
        and (v_lead or t.assigned_to = auth.uid())), '[]'::jsonb));
end $function$;

-- 2. check the five really are back to the 2026-12-12 bodies
do $chk$
declare v_bad text := ''; r record;
begin
  for r in select * from (values
      ('overseer__home_ok',             '337b1c9091422201227c9788e95609ab'),
      ('overseer_can_access_resident',  '30f97486ca020213710e172240179468'),
      ('overseer_portal_my_access',     '0c41679d8eeeb8397f5dfb7bbf6a2c79'),
      ('overseer_today',                'c62fd833e93dc6eeadcd98a21245cdc1'),
      ('overseer_schedule_homes',       '4deb571573cc0772ac63b376bb3d9dec')
    ) as t(fname, body_md5)
  loop
    if not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r.fname and md5(p.prosrc) = r.body_md5) then
      v_bad := v_bad || ' ' || r.fname;
    end if;
  end loop;
  if v_bad <> '' then raise exception 'rollback: not restored to the original body:%', v_bad; end if;
end $chk$;

-- 3. the paired Tasks coverage rows, then the new objects
delete from public.user_coverage where id in (select user_coverage_id from public.overseer_cover where user_coverage_id is not null);
drop function if exists public.overseer_cover_overview();
drop function if exists public.overseer_cover_end(uuid);
drop function if exists public.overseer_cover_set(uuid, uuid, date, date, text);
drop function if exists public.overseer__cover_homes();
drop function if exists public.overseer__is_overseer_user(uuid);
drop function if exists public.overseer__homes_of(uuid);
drop table if exists public.overseer_cover;

commit;
