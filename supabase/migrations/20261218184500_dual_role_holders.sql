-- Dual-role holders: a person who is half one job and half another (owner decision 2026-12-18: Julie Vunimatana is a
-- Team Lead moving to Resident Services Coordinator, and needs FULL function in both while she transitions).
--
-- WHAT THIS DOES
--  * public.functional_dual_role (user_email, role): who holds which extra role IN FULL, as if it were primary. It is a
--    separate list on purpose: an `additional_roles` backup tag (Esther, Nina, Sophia, ...) keeps meaning "backup", and
--    nobody else moves. The list changes only by a migration (RLS on, no policy, no client grant).
--  * public.dual_role_holder(roles[]): yes/no for the signed-in login (active login only).
--  * public.my_dual_roles(): the signed-in login's own dual roles, for the screens.
--  * The database gates that name resident_services_coordinator and read the PRIMARY role only now also say yes to a
--    dual-role holder of a listed role: batch_c_seat (10 gates), can_change_room_type, can_manage_income_pathways,
--    can_read_facility_lease, can_read_facility_ops_reserve_records, can_record_weekly_insurance_check,
--    can_use_mc_lt_track, mc_lt_actor_can_use and the email inbox grants (email_recipient_access).
--    Every other part of each body is live's, unchanged.
-- Seed: jvunimatana@gmail.com -> resident_services_coordinator. Nothing else.
-- Who can read it: no client role reads the table; the two functions return only the caller's own answer.
-- Who can write it: nobody at runtime (migration only).

create table if not exists public.functional_dual_role (
  user_email text not null,
  role text not null,
  note text,
  created_at timestamptz not null default now(),
  primary key (user_email, role),
  constraint functional_dual_role_email_lower check (user_email = lower(user_email))
);
alter table public.functional_dual_role enable row level security;
revoke all on public.functional_dual_role from public, anon, authenticated;

insert into public.functional_dual_role (user_email, role, note)
values ('jvunimatana@gmail.com', 'resident_services_coordinator',
        'Team Lead moving to Resident Services Coordinator: full function in both (2026-12-18)')
on conflict do nothing;

create or replace function public.dual_role_holder(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.user_profile up
      join public.functional_dual_role d on d.user_email = lower(up.email)
     where up.id = auth.uid()
       and coalesce(up.is_active, false)
       and public.normalize_role(d.role) = any (p_roles)
  );
$$;
revoke all on function public.dual_role_holder(text[]) from public, anon;
grant execute on function public.dual_role_holder(text[]) to authenticated, service_role;

create or replace function public.my_dual_roles()
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(public.normalize_role(d.role) order by d.role), '{}'::text[])
    from public.user_profile up
    join public.functional_dual_role d on d.user_email = lower(up.email)
   where up.id = auth.uid()
     and coalesce(up.is_active, false);
$$;
revoke all on function public.my_dual_roles() from public, anon;
grant execute on function public.my_dual_roles() to authenticated, service_role;

-- batch_c_seat: also true for a dual-role holder of a listed role (covers its ten callers).
create or replace function public.batch_c_seat(p_roles text[], p_tokens text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             normalize_role(fa.assigned_role) = any (p_roles)
          or exists (select 1
                       from jsonb_array_elements_text(
                              case when jsonb_typeof(up.tab_access) = 'array' then up.tab_access else '[]'::jsonb end) tok
                      where tok = any (p_tokens))
          or (fa.assigned_role is null and up.role = 'admin')
          or public.dual_role_holder(p_roles)
       )
  );
$function$;

create or replace function public.can_change_room_type()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role = any (array[
        'resident_services_coordinator', 'executive_director', 'app_manager', 'office_manager'
      ])
  ) or public.dual_role_holder(array['resident_services_coordinator']);
$function$;

create or replace function public.can_manage_income_pathways()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (
    select 1 from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active
      and fa.assigned_role in ('resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager')
  ) or public.dual_role_holder(array['resident_services_coordinator']);
$function$;

create or replace function public.can_read_facility_lease()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select public.can_write_facility_lease()
      or exists (
        select 1
          from public.user_profile up
          join public.functional_assignment fa on fa.user_email = up.email
         where up.id = auth.uid()
           and coalesce(up.is_active, false)
           and public.normalize_role(fa.assigned_role) in ('accounting_manager', 'resident_services_coordinator')
      )
      or public.dual_role_holder(array['resident_services_coordinator']);
$function$;

create or replace function public.can_read_facility_ops_reserve_records()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select public.can_use_facility_ops_records()
      or exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role = 'resident_services_coordinator'
  ) or public.dual_role_holder(array['resident_services_coordinator']);
$function$;

create or replace function public.can_record_weekly_insurance_check()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'resident_services_coordinator', 'executive_director', 'office_manager',
        'accounting_manager', 'app_manager'
      ])
  ) or public.dual_role_holder(array['resident_services_coordinator']);
$function$;

create or replace function public.can_use_mc_lt_track()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'placement_agent', 'resident_services_coordinator', 'executive_director',
        'app_manager', 'office_manager'
      ])
  ) or public.dual_role_holder(array['resident_services_coordinator']);
$function$;

create or replace function public.mc_lt_actor_can_use(p_uid uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select p_uid is not null and (exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = p_uid
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'placement_agent', 'resident_services_coordinator', 'executive_director',
        'app_manager', 'office_manager'
      ])
  ) or exists (
    select 1
    from public.user_profile up
    join public.functional_dual_role d on d.user_email = lower(up.email)
    where up.id = p_uid and coalesce(up.is_active, false)
      and public.normalize_role(d.role) = 'resident_services_coordinator'
  ));
$function$;

-- Email inbox grants: a dual-role RSC also gets the four non-admin inboxes (twin of ROLE_INBOX_GRANTS in threadAccess.js).
create or replace function public.email_recipient_access()
returns table(user_id uuid, user_email text, is_supervisor boolean, workforce_all boolean, departments text[])
language sql stable set search_path = public, pg_temp
as $function$
  with me as (
    select up.id, up.email,
      (coalesce(up.role = 'admin', false) or coalesce(up.is_admin, false)) as is_platform_admin,
      coalesce(up.role = 'admin', false) as role_admin,
      coalesce(
        case when jsonb_typeof(up.departments) = 'array' and jsonb_array_length(up.departments) > 0
             then (select array_agg(d) from jsonb_array_elements_text(up.departments) d where d <> '') end,
        case when nullif(up.department, '') is not null then array[up.department] end,
        '{}'::text[]) as own_departments,
      (select case fa.assigned_role
                when 'care_home_admin'    then 'home_admin'
                when 'care_home_director' then 'home_director'
                when 'care_home_staff'    then 'caregiver'
                else fa.assigned_role end
         from functional_assignment fa
        where fa.user_email = up.email
        limit 1) as frole
    from user_profile up
    where up.id = auth.uid()
  ),
  r as (
    select me.*,
      coalesce(me.frole, case when me.is_platform_admin then 'app_manager' end) as role,
      me.role_admin
        or coalesce(coalesce(me.frole, case when me.is_platform_admin then 'app_manager' end)
             in ('executive_director', 'app_manager', 'executive', 'director'), false) as sup
    from me
  ),
  g as (
    select r.*,
      -- ROLE_INBOX_GRANTS in src/lib/threadAccess.js
      case r.role
        when 'accounting_manager'            then array['billing', 'accounting', 'resident_services', 'placement']
        when 'resident_services_coordinator' then array['billing', 'accounting', 'resident_services', 'placement']
        when 'office_manager'                then array['placement', 'accounting', 'resident_services', 'billing', 'admin']
        else '{}'::text[]
      end
      || case when public.dual_role_holder(array['resident_services_coordinator'])
              then array['billing', 'accounting', 'resident_services', 'placement'] else '{}'::text[] end as grants
    from r
  )
  select g.id, g.email, g.sup,
    -- WORKFORCE_INBOX_ROLES in src/lib/threadAccess.js
    coalesce(g.role in ('home_director', 'compliance_manager', 'office_manager'), false),
    case
      -- STANDARD_TEAM_INBOXES
      when g.sup then array['placement', 'accounting', 'resident_services', 'billing', 'admin']
      else coalesce((
        select array_agg(distinct d order by d)
        from unnest(g.own_departments || g.grants) d
        -- ADMIN_INBOX_ROLES in src/lib/threadAccess.js
        where d <> 'admin' or g.role in ('office_manager')
      ), '{}'::text[])
    end
  from g
$function$;

-- The redefined owner-rights functions stay closed to signed-out callers (same grants as before; CREATE OR REPLACE keeps them).
revoke all on function public.batch_c_seat(text[], text[]) from public, anon;
revoke all on function public.can_change_room_type() from public, anon;
revoke all on function public.can_manage_income_pathways() from public, anon;
revoke all on function public.can_read_facility_lease() from public, anon;
revoke all on function public.can_read_facility_ops_reserve_records() from public, anon;
revoke all on function public.can_record_weekly_insurance_check() from public, anon;
revoke all on function public.can_use_mc_lt_track() from public, anon;
revoke all on function public.mc_lt_actor_can_use(uuid) from public, anon;
