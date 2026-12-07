-- Executive report: "Overseer accountability" (read-only; Placement Reports picker, executives only).
--
-- WHAT IT ADDS (three functions, no table, no trigger, no cron job, no email, no data written)
--   public.can_view_overseer_accountability()
--     SQL twin of canViewOverseerAccountability() in src/lib/permissions.js. True for an ACTIVE login whose functional
--     role is executive_director or app_manager (same seats as is_exec_projects_access(), kept as its OWN function so the
--     report can be widened later without moving Lawsuits / Permits access). The role list is tagged /* exec_roles */;
--     src/lib/__tests__/overseerAccountability.test.js parses it and fails if the JS list and this one disagree.
--   public.overseer_accountability__overseers()      (internal, no client grant)
--     The ONE place that says who is listed: an ACTIVE login holding a home_overseer functional_assignment row, except
--     the pilot test login 9951dc70-566d-4dca-af54-24f110540de3.
--   public.overseer_accountability_report(p_week_start date default null)
--     SECURITY DEFINER, 42501 unless can_view_overseer_accountability(). ONE statement returns, for the Monday-Sunday
--     (Pacific) week containing p_week_start (default: this week), one row per overseer per section, or one row per item.
--
-- THE FOUR SECTIONS (every rule is here; the screen and the exports only draw the rows)
--   walkthroughs  A real-home walkthrough still in 'draft' whose due date (rule rhythm.walkthrough: weekday + holiday
--                 shift, read through overseer__rule) is before today (Pacific). days = calendar days past due. The table
--                 has no reason column, so reason is the words "Not recorded". Weeks before the rule
--                 walkthrough_late_start_week are "not tracked": missed walkthroughs only count from that week.
--                 A walkthrough nobody ever started has no row and is NOT listed here.
--   visits        A walkthrough_visit that is over its allowed time (over = true) or whose arrival or departure photo was
--                 skipped. Derived from the stored columns; no flag and no alert is stored. "Not tracked yet" until the
--                 guided visit is switched on (rule page_open.visit_guide, read through walkthrough_visit__enforce()), and
--                 for weeks that end before the day that switch last changed.
--   tasks         Tasks assigned to her (not cancelled) whose due date is in the week and that were late: days late is
--                 v_task_metrics.days_late (calendar days), cut back to the day she FIRST SUBMITTED the task, so time the
--                 reviewer took is not counted against her. Buckets: 1-7, 8-14, 15+ days late. A task that was never done is
--                 counted up to today. days_late is read as it is, so the section is the same before and after the
--                 extension-request PR changes how v_task_metrics counts from.
--   extensions    Rows of task_extension_request (draft PR #1422) requested by her in the week. Read with dynamic SQL
--                 behind to_regclass(), so this file applies, and the function runs, whether or not that table exists.
--                 Until it exists the section is "not tracked": "Extension requests are not live."
--
-- NEVER A MISLEADING ZERO. A section with no data source yet, or a week before the source existed, returns state
-- 'not_tracked' with the reason in note and NO item rows. Only a section that IS tracked can return state 'none'
-- ("nothing found"), and then note says what was checked.
--
-- EXCLUDED EVERYWHERE (one test per exclusion in the proof, each broken on purpose by the mutation script):
--   * the test login 9951dc70-566d-4dca-af54-24f110540de3 (not listed at all);
--   * home 5 (facility.home_number = '5'): any walkthrough, visit, task or extension at that home;
--   * Practice walkthroughs (walkthrough.is_practice).
--
-- WHO CAN READ / WRITE (CLAUDE.md section 0B). Nothing new is stored. The report function is SECURITY DEFINER because the
-- tables it reads (walkthrough, walkthrough_visit) grant nothing to clients; it refuses (42501) anyone who fails the gate.
-- PUBLIC and anon have no EXECUTE on any of the three functions; authenticated may call the gate and the report only.
-- Tested with real roles in supabase/tests/overseer_accountability/.
--
-- Rollback: supabase/rollbacks/20261207034443_rollback_overseer_accountability_report.sql (outside migrations on purpose).

-- -- 1. the gate ------------------------------------------------------------------------------------------------------
create or replace function public.can_view_overseer_accountability()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role = any (array['executive_director', 'app_manager'] /* exec_roles */)
  );
$$;

-- -- 2. who is listed -------------------------------------------------------------------------------------------------
create or replace function public.overseer_accountability__overseers()
returns table (id uuid, name text)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select up.id,
         coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email)
  from public.user_profile up
  where up.is_active
    and up.id <> '9951dc70-566d-4dca-af54-24f110540de3'::uuid          -- the pilot test login: never listed
    and exists (select 1 from public.functional_assignment fa
                where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
$$;

-- -- 3. the report ----------------------------------------------------------------------------------------------------
create or replace function public.overseer_accountability_report(p_week_start date default null)
returns table (
  overseer_id   uuid,
  overseer_name text,
  section       text,   -- walkthroughs | visits | tasks | extensions
  state         text,   -- rows | none | not_tracked
  note          text,   -- why not tracked, or what was checked when nothing was found
  home_number   text,
  home_name     text,
  item          text,
  item_date     date,   -- walkthroughs: due date; visits: arrival day; tasks: due date; extensions: day asked
  days          integer,-- walkthroughs: days past due; tasks: days late; extensions: days asked for; visits: null
  bucket        text,   -- tasks only
  outcome       text,
  reason        text,
  detail        text,
  ref_id        uuid
)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
#variable_conflict use_column
declare
  c_home       constant text := '5';   -- home 5 is the pilot test home: never reported
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_week       date;
  v_end        date;
  v_nt1        text;   -- a section's "not tracked" reason; NULL = tracked
  v_nt2        text;
  v_nt3        text;
  v_nt4        text;
  v_rhythm     jsonb;
  v_due        date;
  v_late_start date;
  v_live_since date;
  v_ext        jsonb := '[]'::jsonb;
begin
  if not public.can_view_overseer_accountability() then
    raise exception 'Not allowed to view the overseer accountability report' using errcode = '42501';
  end if;

  v_week := public.overseer__week_start(coalesce(p_week_start, v_today));
  v_end  := v_week + 6;

  -- section 1: walkthroughs (the due date comes from the rhythm rule, never a second copy of it)
  v_rhythm     := public.overseer__rule('rhythm.walkthrough');
  v_due        := (v_week + ((v_rhythm ->> 'weekday')::int - 1));
  v_due        := case when v_rhythm ->> 'holiday_shift' = 'previous' then public.prev_work_day_on_or_before(v_due)
                       else public.next_work_day_on_or_after(v_due) end;
  v_late_start := (public.overseer__rule('walkthrough_late_start_week') #>> '{}')::date;

  -- section 2: visits ("live since" = the Pacific day the visit-guide switch last changed)
  select (r.updated_at at time zone 'America/Los_Angeles')::date into v_live_since
    from public.overseer_rule r where r.key = 'page_open.visit_guide';

  if v_week > public.overseer__week_start(v_today) then
    v_nt1 := 'This week has not started yet.';
    v_nt2 := v_nt1;
    v_nt3 := v_nt1;
    v_nt4 := v_nt1;
  else
    v_nt1 := case when v_week < public.overseer__week_start(v_late_start)
                  then 'A missed walkthrough counts only from the week of ' || to_char(v_late_start, 'FMMon FMDD, YYYY') || '.' end;
    v_nt2 := case
               when not public.walkthrough_visit__enforce()
                 then 'The guided visit is not switched on yet, so arrival, departure and over-time are not collected.'
               when v_live_since is not null and v_end < v_live_since
                 then 'The guided visit went live on ' || to_char(v_live_since, 'FMMon FMDD, YYYY') || '; earlier weeks were not collected.'
             end;
    v_nt4 := case when to_regclass('public.task_extension_request') is null then 'Extension requests are not live.' end;
  end if;

  -- section 4 is read dynamically so this function compiles and runs with or without the extension table. A table that
  -- exists but cannot be read (a later change of its shape) turns the section into "not tracked", never into an error.
  if v_nt4 is null then
    begin
      execute $q$
        select coalesce(jsonb_agg(jsonb_build_object(
                 'overseer_id', r.requested_by, 'ref_id', r.id, 'home_number', f.home_number,
                 'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item', t.title,
                 'item_date', (r.requested_at at time zone 'America/Los_Angeles')::date,
                 'days', (r.requested_due_date - r.previous_due_date),
                 'outcome', case r.status when 'applied' then 'Moved by her (first extension)'
                                          when 'pending' then 'Waiting for an approver'
                                          when 'approved' then 'Approved'
                                          when 'declined' then 'Declined'
                                          else r.status end,
                 'reason', left(r.reason, 500),
                 'detail', 'Due ' || to_char(r.previous_due_date, 'FMMon FMDD') || ' to ' || to_char(r.requested_due_date, 'FMMon FMDD'))
               order by r.requested_at), '[]'::jsonb)
          from public.task_extension_request r
          join public.task t on t.id = r.task_id
          left join public.facility f on f.id = t.facility_id
         where r.requested_by in (select o.id from public.overseer_accountability__overseers() o)
           and (r.requested_at at time zone 'America/Los_Angeles')::date between $1 and $2
           and coalesce(f.home_number, '') <> $3
      $q$ into v_ext using v_week, v_end, c_home;
    exception when others then
      v_ext := '[]'::jsonb;
      v_nt4 := 'Extension requests exist but could not be read (' || sqlstate || ').';
    end;
  end if;

  return query
  with ov as (
    select o.id, o.name from public.overseer_accountability__overseers() o
  ),
  -- 1. unfinished walkthrough drafts past their due date
  s1 as (
    select w.overseer_id, f.home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name,
           'Weekly walkthrough'::text as item, v_due as item_date, (v_today - v_due) as days,
           null::text as bucket, 'Draft not submitted'::text as outcome, 'Not recorded'::text as reason,
           ('Started ' || to_char(w.walkthrough_date, 'FMMon FMDD') ||
            case when w.arrival_at is null then '; arrival not recorded' else '; arrival recorded' end ||
            case when w.departure_at is null then '; departure not recorded' else '; departure recorded' end)::text as detail,
           w.id as ref_id
    from public.walkthrough w
    left join public.facility f on f.id = w.facility_id
    where not w.is_practice                                   -- Practice never appears
      and w.status = 'draft'
      and w.week_start = v_week
      and v_due < v_today
      and coalesce(f.home_number, '') <> c_home               -- home 5 never appears
      and w.overseer_id in (select ov.id from ov)
  ),
  -- 2. visits over time or with a skipped photo (derived, nothing stored)
  s2 as (
    select vi.overseer_id, f.home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name,
           'Visit'::text as item, (vi.arrival_at at time zone 'America/Los_Angeles')::date as item_date, null::integer as days,
           null::text as bucket,
           concat_ws('; ', case when vi.over then 'Over allowed time' end,
                           case when vi.arrival_skipped then 'Arrival photo skipped' end,
                           case when vi.departure_skipped then 'Departure photo skipped' end)::text as outcome,
           concat_ws(' | ',
             case when vi.over then 'Over time: ' || coalesce(
               case vi.reason_code when 'licensing_visit' then 'Licensing visit'
                                   when 'resident_emergency_awol' then 'Resident emergency or AWOL'
                                   when 'staff_shortage' then 'Staff shortage'
                                   when 'forgot_to_check_out' then 'Forgot to check out'
                                   when 'other' then 'Other' end
               || coalesce(' - ' || nullif(left(vi.reason_text, 300), ''), ''), 'Not recorded') end,
             case when vi.arrival_skipped then 'Arrival skipped: ' || left(vi.arrival_skip_reason, 300) end,
             case when vi.departure_skipped then 'Departure skipped: ' || left(vi.departure_skip_reason, 300) end)::text as reason,
           (case when vi.actual_minutes is null then 'Not checked out'
                 else 'Stayed ' || round(vi.actual_minutes)::text || ' min, allowed ' || round(vi.allowed_minutes)::text
                      || ' (+' || round(vi.grace_minutes)::text || ' grace)'
                      || case when vi.minutes_reliable then '' else '; minutes not reliable (late check-out)' end end)::text as detail,
           vi.id as ref_id
    from public.walkthrough_visit vi
    join public.walkthrough w on w.id = vi.walkthrough_id
    left join public.facility f on f.id = w.facility_id
    where not w.is_practice
      and (vi.over or vi.arrival_skipped or vi.departure_skipped)
      and public.overseer__week_start((vi.arrival_at at time zone 'America/Los_Angeles')::date) = v_week
      and coalesce(f.home_number, '') <> c_home
      and vi.overseer_id in (select ov.id from ov)
  ),
  -- 3. tasks late or not done; counting stops on the day she first submitted
  s3a as (
    select m.task_id, m.assignee, m.title, m.due_date, m.status, m.first_submitted_at, m.closed_at, m.days_late,
           f.home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name,
           case when m.first_submitted_at is null then m.days_late
                else greatest(0, m.days_late - greatest(0,
                       (case when m.closed_at is not null then (m.closed_at at time zone 'America/Los_Angeles')::date else v_today end)
                       - (m.first_submitted_at at time zone 'America/Los_Angeles')::date)) end as eff_late
    from public.v_task_metrics m
    join public.task t on t.id = m.task_id
    left join public.facility f on f.id = t.facility_id
    where m.assignee in (select ov.id from ov)
      and m.status <> 'cancelled'
      and m.due_date between v_week and v_end
      and coalesce(f.home_number, '') <> c_home
  ),
  s3 as (
    select a.assignee as overseer_id, a.home_number, a.home_name, a.title as item, a.due_date as item_date, a.eff_late as days,
           case when a.eff_late between 1 and 7 then '1-7 days late (first week)'
                when a.eff_late between 8 and 14 then '8-14 days late (second week)'
                else '15+ days late (later)' end as bucket,
           case when a.first_submitted_at is null and a.status in ('pending', 'rework') then 'Not done'
                when a.status = 'approved' then 'Done late'
                when a.status = 'submitted' then 'Submitted late, waiting on review'
                else 'Submitted late, sent back' end as outcome,
           null::text as reason,
           ('Due ' || to_char(a.due_date, 'FMMon FMDD') || '; days counted to ' ||
            case when a.first_submitted_at is not null then 'her submit on ' || to_char(a.first_submitted_at at time zone 'America/Los_Angeles', 'FMMon FMDD')
                 when a.closed_at is not null then 'close on ' || to_char(a.closed_at at time zone 'America/Los_Angeles', 'FMMon FMDD')
                 else 'today' end)::text as detail,
           a.task_id as ref_id
    from s3a a
    where a.eff_late >= 1
  ),
  -- 4. extension requests (rows read above)
  s4 as (
    select x.overseer_id, x.home_number, x.home_name, x.item, x.item_date, x.days, null::text as bucket,
           x.outcome, x.reason, x.detail, x.ref_id
    from jsonb_to_recordset(v_ext) as x(overseer_id uuid, ref_id uuid, home_number text, home_name text, item text,
                                        item_date date, days integer, outcome text, reason text, detail text)
  ),
  items as (
    select 1 as sec_no, s1.* from s1 where v_nt1 is null
    union all select 2, s2.* from s2 where v_nt2 is null
    union all select 3, s3.* from s3 where v_nt3 is null
    union all select 4, s4.* from s4 where v_nt4 is null
  ),
  secs as (
    select * from (values
      (1, 'walkthroughs', v_nt1, 'No unfinished walkthrough draft is past its due date.'),
      (2, 'visits',       v_nt2, 'No visit is over its allowed time and no arrival or departure photo was skipped.'),
      (3, 'tasks',        v_nt3, 'No task due this week was late or left undone.'),
      (4, 'extensions',   v_nt4, 'No extension was requested this week.')
    ) as s(sec_no, section, nt, none_note)
  ),
  grid as (
    select o.id as oid, o.name as oname, s.sec_no, s.section, s.nt, s.none_note from ov o cross join secs s
  )
  select g.oid, g.oname, g.section,
         case when g.nt is not null then 'not_tracked' when i.ref_id is null then 'none' else 'rows' end,
         case when g.nt is not null then g.nt when i.ref_id is null then g.none_note end,
         i.home_number, i.home_name, i.item, i.item_date, i.days, i.bucket, i.outcome, i.reason, i.detail, i.ref_id
  from grid g
  left join items i on i.sec_no = g.sec_no and i.overseer_id = g.oid
  order by g.oname, g.oid, g.sec_no, i.item_date nulls last, i.days desc nulls last, i.item, i.ref_id;
end
$$;

-- -- 4. grants ----------------------------------------------------------------------------------------------------------
revoke all on function public.can_view_overseer_accountability() from public, anon;
revoke all on function public.overseer_accountability__overseers() from public, anon, authenticated;
revoke all on function public.overseer_accountability_report(date) from public, anon;
grant execute on function public.can_view_overseer_accountability() to authenticated;
grant execute on function public.overseer_accountability_report(date) to authenticated;

notify pgrst, 'reload schema';
