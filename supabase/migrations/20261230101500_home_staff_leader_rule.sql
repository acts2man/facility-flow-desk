-- Home staff lists: Home Directors and Team Leads never appear on a home's staff list (owner rule 2026-12-29).
-- They appear only where they are, at THAT home, the licensee, a caregiver, or the administrator on record, and then they
-- are shown as that role, never as "Care Home Director" / "Team Lead".
--
-- One shared definition, used by the screens (home_staff_leader_rows) and by any database view that lists a home's staff
-- (staff_shown_on_home_list / staff_home_leader_exception). Read-only; nothing is stored and no row is changed.
--
-- Who is a "leader": a staff row whose job title (staff.role) or any role row (staff_role_assignment.staff_role) is
-- care_home_director / team_lead (legacy home_director, compliance_manager, care_home_admin, manager count too), or whose
-- login (staff.contact_email = user_profile.email) has primary functional role home_director / care_home_director /
-- compliance_manager.
-- The exception at a home: an ACTIVE role row there with staff_role licensee or caregiver (legacy caregiver synonyms count),
-- or an administrator certificate that is on record for that home (admin_cert_home.is_on_record, via admin_cert_person.staff_id).

create or replace function public.staff_is_home_leader(p_staff_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.staff s
     where s.id = p_staff_id
       and (
         lower(coalesce(s.role, '')) in ('care_home_director', 'home_director', 'team_lead', 'compliance_manager', 'care_home_admin', 'manager')
         or exists (select 1 from public.staff_role_assignment r
                     where r.staff_id = s.id
                       and lower(coalesce(r.staff_role, '')) in ('care_home_director', 'home_director', 'team_lead', 'compliance_manager', 'care_home_admin', 'manager'))
         or (nullif(btrim(s.contact_email), '') is not null and exists (
               select 1 from public.functional_assignment fa
                where lower(btrim(fa.user_email)) = lower(btrim(s.contact_email))
                  and lower(coalesce(fa.assigned_role, '')) in ('home_director', 'care_home_director', 'compliance_manager')))
       )
  );
$$;

-- 'licensee' | 'administrator_on_record' | 'caregiver' | null: why a leader may still be listed at this home.
create or replace function public.staff_home_leader_exception(p_staff_id uuid, p_facility_id uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when exists (select 1 from public.staff_role_assignment r
                  where r.staff_id = p_staff_id and r.facility_id = p_facility_id and r.status = 'active'
                    and lower(coalesce(r.staff_role, '')) = 'licensee') then 'licensee'
    when exists (select 1 from public.admin_cert_person p
                   join public.admin_certificate c on c.person_id = p.id
                   join public.admin_cert_home h on h.certificate_id = c.id
                  where p.staff_id = p_staff_id and h.facility_id = p_facility_id and h.is_on_record) then 'administrator_on_record'
    when exists (select 1 from public.staff_role_assignment r
                  where r.staff_id = p_staff_id and r.facility_id = p_facility_id and r.status = 'active'
                    and lower(coalesce(r.staff_role, '')) in ('caregiver', 'primary_caregiver', 'care_home_staff', 'reliever_volunteer')) then 'caregiver'
  end
  where p_staff_id is not null and p_facility_id is not null;
$$;

-- True when this person may appear on this home's staff list. Everyone who is not a leader: true (no change).
create or replace function public.staff_shown_on_home_list(p_staff_id uuid, p_facility_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not public.staff_is_home_leader(p_staff_id)
      or public.staff_home_leader_exception(p_staff_id, p_facility_id) is not null;
$$;

-- For the screens: every leader with whether they are shown at this home and, if so, as what. Ids and a role key only.
create or replace function public.home_staff_leader_rows(p_facility_id uuid)
returns table (staff_id uuid, shown boolean, show_as text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id,
         public.staff_home_leader_exception(s.id, p_facility_id) is not null,
         public.staff_home_leader_exception(s.id, p_facility_id)
    from public.staff s
   where auth.uid() is not null
     and public.staff_is_home_leader(s.id);
$$;

revoke all on function public.staff_is_home_leader(uuid) from public, anon;
revoke all on function public.staff_home_leader_exception(uuid, uuid) from public, anon;
revoke all on function public.staff_shown_on_home_list(uuid, uuid) from public, anon;
revoke all on function public.home_staff_leader_rows(uuid) from public, anon;
grant execute on function public.staff_is_home_leader(uuid) to authenticated, service_role;
grant execute on function public.staff_home_leader_exception(uuid, uuid) to authenticated, service_role;
grant execute on function public.staff_shown_on_home_list(uuid, uuid) to authenticated, service_role;
grant execute on function public.home_staff_leader_rows(uuid) to authenticated, service_role;

comment on function public.staff_shown_on_home_list(uuid, uuid) is
  'Owner rule 2026-12-29: Home Directors and Team Leads are never on a home''s staff list unless, at that home, they are the licensee, a caregiver or the administrator on record. Use this in any view or screen that lists a home''s staff.';
