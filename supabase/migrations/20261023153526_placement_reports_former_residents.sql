-- Placement Reports → "Former Residents" (read-only report).
--
-- The placement team re-approaches residents who moved out about another of
-- our homes. This migration adds two functions and changes no data:
--
--   public.can_view_placement_reports()
--     Mirrors the app's route gate for /agent-metrics (canAccess in
--     src/lib/permissions.js; client twin canViewPlacementReports()). True for
--     an ACTIVE login when ANY of:
--       • primary functional role is a blanket-access role
--         (app_manager, executive_director, office_manager, compliance_manager);
--       • it has a functional role, and that role or one of its
--         additional_roles has /agent-metrics in ROLE_NAV_ACCESS (placement_agent);
--       • it has a functional role and a tab_access token that opens
--         /agent-metrics ("Reports");
--       • it has NO functional role and platform role is 'admin'.
--     A login with no functional role and no admin gets nothing (canAccess
--     returns before tab_access for them). The three lists below are tagged
--     /* blanket_roles */, /* nav_roles */ and /* tab_tokens */;
--     src/lib/__tests__/placementReports.test.js parses them and fails if the
--     JS gate and this function ever disagree.
--
--   public.placement_report_former_residents(p_from, p_to, p_all_time,
--                                           p_include_deceased)
--     SECURITY DEFINER; refuses (42501) unless can_view_placement_reports().
--     Rules (owner, 2026-10-23):
--       1. resident.status = 'discharged' only (resident_stay.is_current is
--          NOT used; it is stale). 'active' / 'pending' never appear.
--       2. do_not_readmit = true is never returned. No override.
--       3. Deceased are hidden unless p_include_deceased. Deceased =
--          status 'deceased' OR discharge_type 'deceased' OR discharge_reason
--          mentions passed away / passed on / died / deceased / death
--          (case-insensitive; "hospice" and "expired" deliberately not used).
--          status = 'deceased' rows appear only when the box is ticked.
--       4. Hidden when first_name, last_name and date_of_birth exactly match
--          an active resident.
--       5. Default range = last 60 days of discharge_date (Pacific). A NULL
--          discharge_date appears only under p_all_time.
--     Home left = the resident's latest Assignment → Bed → Room → Facility;
--     only when the resident has no assignment at all does it fall back to
--     resident.assigned_facility_id (home_source says which). LLC comes from
--     facility.llc_id, never resident.llc_id. No diagnosis, health, SSN or
--     income fields are returned. Soft-deleted residents are left out.

create or replace function public.can_view_placement_reports()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- blanket-access functional roles (primary role only)
             normalize_role(nullif(fa.assigned_role, '')) = any (array['app_manager','executive_director','office_manager','compliance_manager'] /* blanket_roles */)
             -- with a functional role: nav allow-list (primary or additional) or a tab grant
          or (
               nullif(fa.assigned_role, '') is not null
               and (
                     normalize_role(fa.assigned_role) = any (array['placement_agent'] /* nav_roles */)
                  or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['placement_agent'] /* nav_roles */
                  or coalesce(up.tab_access, '[]'::jsonb) ?| array['Reports'] /* tab_tokens */
               )
             )
             -- no functional role: platform admin only
          or (nullif(fa.assigned_role, '') is null and up.role = 'admin')
       )
  );
$$;

revoke all on function public.can_view_placement_reports() from public, anon;
grant execute on function public.can_view_placement_reports() to authenticated;

create or replace function public.placement_report_former_residents(
  p_from             date    default null,
  p_to               date    default null,
  p_all_time         boolean default false,
  p_include_deceased boolean default false
)
returns table (
  resident_id                    uuid,
  first_name                     text,
  last_name                      text,
  resident_status                text,
  facility_id                    uuid,
  home_name                      text,
  llc_code                       text,
  llc_name                       text,
  home_source                    text,
  discharge_date                 date,
  discharge_type                 text,
  discharge_reason               text,
  is_deceased                    boolean,
  notes                          jsonb,
  responsible_party_name         text,
  responsible_party_relationship text,
  responsible_party_phone        text,
  responsible_party_email        text,
  days_since_discharge           integer
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_from  date;
  v_to    date;
begin
  if not public.can_view_placement_reports() then
    raise exception 'Not allowed to view placement reports' using errcode = '42501';
  end if;

  if not coalesce(p_all_time, false) then
    v_from := coalesce(p_from, v_today - 60);
    v_to   := coalesce(p_to, v_today);
    if v_from > v_to then
      raise exception 'The start date must be on or before the end date' using errcode = '22023';
    end if;
  end if;

  return query
  with base as (
    select r.*,
           (    r.status = 'deceased'
             or coalesce(r.discharge_type, '') = 'deceased'
             or coalesce(r.discharge_reason, '') ~* '(passed\s+away|passed\s+on|\mdied\M|deceased|\mdeath\M)'
           ) as dec
      from resident r
     where (r.status = 'discharged' or (coalesce(p_include_deceased, false) and r.status = 'deceased'))
       and not coalesce(r.is_soft_deleted, false)
       and not coalesce(r.do_not_readmit, false)
       and not exists (
             select 1
               from resident x
              where x.status = 'active'
                and x.id <> r.id
                and x.first_name = r.first_name
                and x.last_name = r.last_name
                and x.date_of_birth = r.date_of_birth
           )
       and (
             coalesce(p_all_time, false)
          or (r.discharge_date is not null and r.discharge_date between v_from and v_to)
           )
  )
  select b.id,
         b.first_name,
         b.last_name,
         b.status,
         f.id,
         case when f.id is null then null
              when nullif(f.home_number, '') is not null then '#' || f.home_number || ' ' || regexp_replace(f.name, '^#\d+\s*', '')
              else f.name end,
         l.llc_id,
         l.name,
         case when la.facility_id is not null then 'assignment'
              when f.id is not null then 'resident_record'
              else null end,
         b.discharge_date,
         b.discharge_type,
         b.discharge_reason,
         b.dec,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'note_type', n.note_type,
                    'body', n.body,
                    'created_at', n.created_at,
                    'discharge_related', n.body ~* '(discharg|move[ds]?[\s-]out|moving\s+out)'
                  ) order by (n.body ~* '(discharg|move[ds]?[\s-]out|moving\s+out)') desc, n.created_at desc)
             from resident_note n
            where n.resident_id = b.id
              and n.deleted_at is null
         ), '[]'::jsonb),
         nullif(btrim(b.responsible_party_name), ''),
         case when b.responsible_party_relationship = 'other'
                   and nullif(btrim(b.responsible_party_relationship_other), '') is not null
              then btrim(b.responsible_party_relationship_other)
              else nullif(btrim(b.responsible_party_relationship), '') end,
         nullif(btrim(b.responsible_party_phone), ''),
         nullif(btrim(b.responsible_party_email), ''),
         case when b.discharge_date is null then null else (v_today - b.discharge_date) end
    from base b
    left join lateral (
           select ro.facility_id
             from assignment a
             join bed  bd on bd.id = a.bed_id
             join room ro on ro.id = bd.room_id
            where a.resident_id = b.id
            order by coalesce(a.end_date, a.start_date) desc nulls last,
                     a.start_date desc nulls last,
                     a.created_at desc
            limit 1
         ) la on true
    left join facility f
           on f.id = coalesce(la.facility_id,
                              case when not exists (select 1 from assignment a2 where a2.resident_id = b.id)
                                   then b.assigned_facility_id end)
    left join llc l on l.llc_id = f.llc_id
   where coalesce(p_include_deceased, false) or not b.dec
   order by b.discharge_date desc nulls last, b.last_name, b.first_name;
end;
$$;

revoke all on function public.placement_report_former_residents(date, date, boolean, boolean) from public, anon;
grant execute on function public.placement_report_former_residents(date, date, boolean, boolean) to authenticated;
