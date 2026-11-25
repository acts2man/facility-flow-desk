-- Batch C of the 26 "row security off" tables: resident assessments, backfill plans, coverage lapses, insurance
-- workflow (+ activity), move history, Title 22 conditions.
-- Proof (rolled back): supabase/tests/rls_batch_c/01_rollback_test.sql.
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/20261125211500_rollback_rls_close_batch_c_resident_insurance_tables.sql
--
-- Seven tables have row security OFF and no policy, so any signed-in login can read, change, delete or wipe them (they also hold
-- TRUNCATE / REFERENCES / TRIGGER; TRUNCATE ignores RLS). `anon` holds nothing on any of them.
-- Live row counts 2026-11-25: assessment 0, backfill_plan 4, coverage_lapse_event 4, insurance_workflow 36,
-- insurance_workflow_activity 15, move_history 19, title22_condition 16.
--
-- WHAT THIS DOES
--   1. Enables row level security (not FORCE: postgres, service_role, supabase_admin and ai_readonly_reader keep BYPASSRLS, so every
--      SECURITY DEFINER function, trigger, cron job and service-role edge function behaves exactly as today).
--   2. One policy per command, limited to the seats that use that command today (access lists were computed from canAccess() in
--      src/lib/permissions.js for every role and tab grant, not guessed).
--   3. Revokes TRUNCATE / REFERENCES / TRIGGER from authenticated, and everything from anon / PUBLIC.
--
-- WHO MAY DO WHAT (owner answers 2026-11-25: Team Leads edit the insurance workflow; Home Directors see every resident's
-- assessments, Home Admins only their assigned homes; backfill_plan stays readable)
--   assessment                  read/insert/update  can_use_all_resident_assessments() (executive_director, app_manager,
--                               office_manager, compliance_manager, resident_services_coordinator, home_director)
--                               OR a primary home_admin for a resident currently placed in one of their assigned homes.
--                               No delete (no screen deletes).
--   backfill_plan               read   any signed-in login (OPEN ON PURPOSE: the main dashboard, the lead page and the mobile
--                                      home screens load it for many seats; the table holds 4 rows of bed/lead ids, dates, notes)
--                               insert/update  can_use_backfill_plans() (the /backfill route seats + the Placement tab grant)
--   coverage_lapse_event, insurance_workflow, insurance_workflow_activity
--                               read/insert/update  can_use_insurance_workflow() (resident_services_coordinator,
--                               executive_director, office_manager, accounting_manager, app_manager, compliance_manager)
--                               No delete. record_weekly_insurance_check() is SECURITY DEFINER and is unaffected.
--   move_history                read    can_read_move_history() (every seat that opens a resident, plus the Reports tab grant)
--                               insert  can_open_resident_records() (the Transfer button on a resident runs
--                                       transfer_resident(), SECURITY INVOKER, which inserts the row as the caller)
--                               delete  can_purge_move_history() (app_manager only: the Purge Test Resident page)
--   title22_condition           read    any signed-in login (fixed reference list). No client write exists; edits happen by migration.
--
-- WHAT STOPS WORKING FOR WHOM
--   A seat that can open a resident but is outside the insurance gate (placement_agent, a Home Director with the Residents tab)
--   sees the Insurance tab's workflow panel empty and cannot start or edit a workflow. A placement_agent cannot read assessments.
--   A signed-in seat outside the backfill gate can read but not create or change a backfill plan.
--
-- Latent-risk fix: the gates read user_profile.tab_access only when it is a JSON array.

-- ---------------------------------------------------------------------------------------------------------------------------
-- One internal seat test (never callable by a client) and the named gates built on it. All read auth.uid(), never a client role.
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.batch_c_seat(p_roles text[], p_tokens text[])
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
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
       )
  );
$fn$;

create or replace function public.can_use_insurance_workflow()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['resident_services_coordinator','executive_director','office_manager',
                                   'accounting_manager','app_manager','compliance_manager'], array[]::text[]);
$fn$;

create or replace function public.can_use_backfill_plans()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['compliance_manager','executive_director','office_manager','app_manager',
                                   'resident_services_coordinator','placement_agent'], array['Placement']);
$fn$;

create or replace function public.can_open_resident_records()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['compliance_manager','executive_director','office_manager','app_manager',
                                   'accounting_manager','resident_services_coordinator','placement_agent'], array['Residents']);
$fn$;

create or replace function public.can_read_move_history()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['compliance_manager','executive_director','office_manager','app_manager',
                                   'accounting_manager','resident_services_coordinator','placement_agent'],
                             array['Residents','Reports']);
$fn$;

create or replace function public.can_purge_move_history()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager'], array[]::text[]);
$fn$;

create or replace function public.can_use_all_resident_assessments()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['executive_director','office_manager','app_manager','compliance_manager',
                                   'resident_services_coordinator','home_director'], array[]::text[]);
$fn$;

-- A primary home_admin, for a resident whose CURRENT placement (Assignment -> Bed -> Room -> Facility) is in a home assigned to them.
create or replace function public.assessment_home_admin_ok(p_resident_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and normalize_role(fa.assigned_role) = 'home_admin'
       and exists (
             select 1
               from assignment a
               join bed b  on b.id = a.bed_id
               join room r on r.id = b.room_id
               join user_facility_access ufa on ufa.facility_id = r.facility_id and lower(ufa.user_email) = lower(up.email)
              where a.resident_id = p_resident_id
                and a.status = 'active')
  );
$fn$;

revoke all on function public.batch_c_seat(text[], text[]) from public, anon, authenticated;
revoke all on function public.can_use_insurance_workflow()      from public, anon;
revoke all on function public.can_use_backfill_plans()          from public, anon;
revoke all on function public.can_open_resident_records()       from public, anon;
revoke all on function public.can_read_move_history()           from public, anon;
revoke all on function public.can_purge_move_history()          from public, anon;
revoke all on function public.can_use_all_resident_assessments() from public, anon;
revoke all on function public.assessment_home_admin_ok(uuid)    from public, anon;
grant execute on function public.can_use_insurance_workflow()      to authenticated, service_role;
grant execute on function public.can_use_backfill_plans()          to authenticated, service_role;
grant execute on function public.can_open_resident_records()       to authenticated, service_role;
grant execute on function public.can_read_move_history()           to authenticated, service_role;
grant execute on function public.can_purge_move_history()          to authenticated, service_role;
grant execute on function public.can_use_all_resident_assessments() to authenticated, service_role;
grant execute on function public.assessment_home_admin_ok(uuid)    to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Row level security + policies
-- ---------------------------------------------------------------------------------------------------------------------------
alter table public.assessment                  enable row level security;
alter table public.backfill_plan               enable row level security;
alter table public.coverage_lapse_event        enable row level security;
alter table public.insurance_workflow          enable row level security;
alter table public.insurance_workflow_activity enable row level security;
alter table public.move_history                enable row level security;
alter table public.title22_condition           enable row level security;

-- assessment
create policy assessment_select on public.assessment for select to authenticated
  using ((select public.can_use_all_resident_assessments()) or public.assessment_home_admin_ok(resident_id));
create policy assessment_insert on public.assessment for insert to authenticated
  with check ((select public.can_use_all_resident_assessments()) or public.assessment_home_admin_ok(resident_id));
create policy assessment_update on public.assessment for update to authenticated
  using ((select public.can_use_all_resident_assessments()) or public.assessment_home_admin_ok(resident_id))
  with check ((select public.can_use_all_resident_assessments()) or public.assessment_home_admin_ok(resident_id));

-- backfill_plan (read stays open on purpose, see header)
create policy backfill_plan_select_signed_in on public.backfill_plan for select to authenticated using (true);
create policy backfill_plan_insert on public.backfill_plan for insert to authenticated
  with check ((select public.can_use_backfill_plans()));
create policy backfill_plan_update on public.backfill_plan for update to authenticated
  using ((select public.can_use_backfill_plans())) with check ((select public.can_use_backfill_plans()));

-- insurance trio
create policy coverage_lapse_event_select on public.coverage_lapse_event for select to authenticated
  using ((select public.can_use_insurance_workflow()));
create policy coverage_lapse_event_insert on public.coverage_lapse_event for insert to authenticated
  with check ((select public.can_use_insurance_workflow()));
create policy coverage_lapse_event_update on public.coverage_lapse_event for update to authenticated
  using ((select public.can_use_insurance_workflow())) with check ((select public.can_use_insurance_workflow()));

create policy insurance_workflow_select on public.insurance_workflow for select to authenticated
  using ((select public.can_use_insurance_workflow()));
create policy insurance_workflow_insert on public.insurance_workflow for insert to authenticated
  with check ((select public.can_use_insurance_workflow()));
create policy insurance_workflow_update on public.insurance_workflow for update to authenticated
  using ((select public.can_use_insurance_workflow())) with check ((select public.can_use_insurance_workflow()));

create policy insurance_workflow_activity_select on public.insurance_workflow_activity for select to authenticated
  using ((select public.can_use_insurance_workflow()));
create policy insurance_workflow_activity_insert on public.insurance_workflow_activity for insert to authenticated
  with check ((select public.can_use_insurance_workflow()));
create policy insurance_workflow_activity_update on public.insurance_workflow_activity for update to authenticated
  using ((select public.can_use_insurance_workflow())) with check ((select public.can_use_insurance_workflow()));

-- move_history
create policy move_history_select on public.move_history for select to authenticated
  using ((select public.can_read_move_history()));
create policy move_history_insert on public.move_history for insert to authenticated
  with check ((select public.can_open_resident_records()));
create policy move_history_delete on public.move_history for delete to authenticated
  using ((select public.can_purge_move_history()));

-- title22_condition (fixed reference list; no client write)
create policy title22_condition_select_signed_in on public.title22_condition for select to authenticated using (true);

-- ---------------------------------------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on public.assessment, public.backfill_plan, public.coverage_lapse_event, public.insurance_workflow,
              public.insurance_workflow_activity, public.move_history, public.title22_condition from public, anon;
revoke truncate, references, trigger on public.assessment, public.backfill_plan, public.coverage_lapse_event,
              public.insurance_workflow, public.insurance_workflow_activity, public.move_history,
              public.title22_condition from authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Self-check
-- ---------------------------------------------------------------------------------------------------------------------------
do $$
declare v_tabs text[] := array['assessment','backfill_plan','coverage_lapse_event','insurance_workflow',
                               'insurance_workflow_activity','move_history','title22_condition'];
        n int;
begin
  select count(*) into n from pg_class c join pg_namespace s on s.oid=c.relnamespace
   where s.nspname='public' and c.relname = any(v_tabs) and c.relrowsecurity;
  if n <> 7 then raise exception 'RLS not on for all 7 tables (%)', n; end if;

  select count(*) into n from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace s on s.oid=c.relnamespace
   where s.nspname='public' and c.relname = any(v_tabs);
  if n <> 19 then raise exception 'expected 19 policies, found %', n; end if;

  -- the only open (true) policies are the two intentional read policies
  select count(*) into n from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace s on s.oid=c.relnamespace
   where s.nspname='public' and c.relname = any(v_tabs)
     and (pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true')
     and p.polname not in ('backfill_plan_select_signed_in','title22_condition_select_signed_in');
  if n <> 0 then raise exception '% unexpected open policies', n; end if;

  if exists (select 1 from information_schema.role_table_grants
              where table_schema='public' and table_name = any(v_tabs) and grantee in ('anon','PUBLIC')) then
    raise exception 'anon/PUBLIC still hold a table privilege';
  end if;

  if exists (select 1 from pg_proc p join pg_namespace s on s.oid=p.pronamespace
              where s.nspname='public'
                and p.proname in ('batch_c_seat','can_use_insurance_workflow','can_use_backfill_plans','can_open_resident_records',
                                  'can_read_move_history','can_purge_move_history','can_use_all_resident_assessments',
                                  'assessment_home_admin_ok')
                and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('public', p.oid, 'EXECUTE'))) then
    raise exception 'a Batch C gate is executable by anon/PUBLIC';
  end if;
end $$;
