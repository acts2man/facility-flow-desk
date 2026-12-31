-- Admin team inbox for named people (owner request 2026-12-23).
--
-- WHAT THIS DOES
--  * public.admin_inbox_member (user_id): the people who may open the Admin team inbox WITHOUT holding an
--    owner-tier role. Separate list on purpose: a role grant would widen far more than an inbox
--    (office_manager is owner-tier), and `departments` can never grant Admin. Changes only by a migration
--    (RLS on, no policy, no client grant).
--  * public.my_admin_inbox_access(): the signed-in login's own yes/no (active login only), for the screens.
--  * public.email_recipient_access() (the SQL twin of getAccessibleDepartments) adds 'admin' for a member.
--    Every other line of its body is the live one from 20261218184500, unchanged.
-- Seed: one login, by its id. Nothing else about that person's access changes (roles stay as they are).
-- Who can read it: nobody directly; the function answers only for the caller. Who can write it: migration only.
-- Read and reply: thread access is enforced in the app (threadAccess.js) for read and reply alike, so a member
-- who can open Admin threads can reply in them exactly like every other seat that has the inbox.

create table if not exists public.admin_inbox_member (
  user_id uuid primary key,
  note text,
  created_at timestamptz not null default now()
);
alter table public.admin_inbox_member enable row level security;
revoke all on public.admin_inbox_member from public, anon, authenticated;

insert into public.admin_inbox_member (user_id, note)
values ('89ee67c1-c54a-499b-856b-17b54e37dea9', 'Admin team inbox (owner request 2026-12-23)')
on conflict do nothing;

create or replace function public.my_admin_inbox_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.user_profile up
      join public.admin_inbox_member m on m.user_id = up.id
     where up.id = auth.uid()
       and coalesce(up.is_active, false)
  );
$$;
revoke all on function public.my_admin_inbox_access() from public, anon;
grant execute on function public.my_admin_inbox_access() to authenticated, service_role;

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
              then array['billing', 'accounting', 'resident_services', 'placement'] else '{}'::text[] end
      -- named Admin-inbox members (src/lib/adminInboxGrant.js)
      || case when public.my_admin_inbox_access() then array['admin'] else '{}'::text[] end as grants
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
        -- ADMIN_INBOX_ROLES in src/lib/threadAccess.js (or a named member, folded into grants above)
        where d <> 'admin' or g.role in ('office_manager') or public.my_admin_inbox_access()
      ), '{}'::text[])
    end
  from g
$function$;
