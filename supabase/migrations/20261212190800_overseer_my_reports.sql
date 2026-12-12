-- Administrator Overseer: "My Reports" (stage 1), the weekly view of HER OWN numbers.
--
-- ONE new read-only function, public.overseer_my_reports(week, home, include_test), and ONE new rule row, my_reports_start_week.
-- It writes nothing, adds no table, column, policy, trigger or cron job, and does not touch scorecards, walkthrough_submit, any task
-- logic or the page switch (page_open.my_reports stays "false"). Rollback: supabase/rollbacks/20261212190800_rollback_overseer_my_reports.sql.
-- Proof: supabase/tests/overseer_my_reports/ (one live batch that always ends in RAISE EXCEPTION).
--
-- WHAT IT ANSWERS. For the signed-in overseer, for one Monday-based Pacific week, over HER homes only:
--   * tasks      : tasks assigned to her and due that week that are late or were left undone. Same counting as the executive
--                  accountability report: days late come from v_task_metrics, and counting stops on the day she first submitted.
--   * visits_over: her visits that week that went over the allowed time (walkthrough_visit.over), with the reason she gave.
--   * visit_minutes: her real-home visits that week (never practice), in minutes: total stayed, total allowed, and by home. A visit with no check-out, or whose
--                  minutes are flagged not reliable (a late check-out), is COUNTED SEPARATELY and never added into the total.
--   Scorecards are NOT read here: the screen reads them through the existing scorecard_list_for_home, which already lets any overseer
--   assigned to a home read that home's scorecards.
--
-- ACCESS. Only a login whose role is home_overseer (overseer__is_overseer()). Leadership, every other role and anon get 42501 and no
-- data (an executive view of an overseer's My Reports is not part of stage 1). A home she is not assigned to is 42501 too.
--   * HER homes = overseer__my_homes() (active main homes on her user_facility_access rows). A task, visit or minute for any other home
--     is never returned, even when the task is assigned to her.
--   * Home 5 (the pilot test home) is left out by default; p_include_test = true brings it back. Practice walkthroughs never appear:
--     they have no home, a visit row needs one (read live 2026-12-12: 1 practice walkthrough, 0 with a home, 0 practice visits), and the
--     visit query leaves them out as a guard.
--   * A task with no home (facility_id null) that is assigned to her is included in the all-homes view, and not when one home is chosen.
--
-- RANGE ("this week forward"). The report counts from the Monday in the rule my_reports_start_week (seeded 2026-12-07, the week of this
-- decision; changes only through overseer_rule_set). An earlier week answers "My Reports starts from the week of ..." and a week that
-- has not started answers "This week has not started yet." Neither reads a row. Same pattern as walkthrough_late_start_week.
--
-- SECURITY DEFINER because overseer__my_homes() / overseer__is_overseer() are not executable by signed-in logins and the tables are not
-- readable by her. The role test is the first statement; the caller's id is auth.uid() and nothing in the signature can name another
-- person. PUBLIC and anon are revoked; authenticated and service_role may execute (the same grants as overseer_tuesday_ranking()).

insert into public.overseer_rule (key, value, note)
values ('my_reports_start_week', '"2026-12-07"'::jsonb,
        'My Reports: the first Monday it counts from ("this week forward"). Earlier weeks answer "starts from the week of ...".')
on conflict (key) do nothing;

create or replace function public.overseer_my_reports(
  p_week_start    date    default null,
  p_facility_id   uuid    default null,
  p_include_test  boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
#variable_conflict use_column
declare
  c_test_home constant text := '5';   -- home 5 is the pilot test home: hidden unless p_include_test
  v_uid     uuid := auth.uid();
  v_today   date := public.overseer__today();
  v_cur     date := public.overseer__week_start(public.overseer__today());
  v_week    date;
  v_end     date;
  v_floor   date;
  v_incl    boolean := coalesce(p_include_test, false);
  v_scope   uuid[];
  v_homes   jsonb;
  v_nt      text;          -- why the whole week is not read (before the start week, or not started); NULL = read it
  v_nt_vis  text;          -- why the visit sections are not read
  v_t_rows  jsonb := '[]'::jsonb;
  v_o_rows  jsonb := '[]'::jsonb;
  v_m_homes jsonb := '[]'::jsonb;
  v_m_cnt   integer := 0;
  v_m_skip  integer := 0;
  v_m_stay  numeric := 0;
  v_m_allow numeric := 0;
begin
  if not public.overseer__is_overseer() then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;

  v_floor := (public.overseer__rule('my_reports_start_week') #>> '{}')::date;
  -- 'infinity' / '-infinity' are valid dates but have no Monday week. Treat them as a week that is not tracked (far future / far past),
  -- so the answer is "not tracked" with a reason and real dates, never "none" (which would read as "nothing was late").
  if p_week_start = 'infinity'::date then
    v_week := v_cur + 7;                                         -- later than the current week: "has not started yet"
  elsif p_week_start = '-infinity'::date then
    v_week := public.overseer__week_start(v_floor) - 7;          -- earlier than the start week: "starts from the week of ..."
  else
    v_week := public.overseer__week_start(coalesce(p_week_start, v_today));
  end if;
  v_end   := v_week + 6;

  -- her homes, minus the test home unless asked for
  select coalesce(array_agg(f.id), '{}'::uuid[])
    into v_scope
    from public.facility f
   where f.id in (select public.overseer__my_homes())
     and (v_incl or coalesce(f.home_number, '') <> c_test_home);

  if p_facility_id is not null and not (p_facility_id = any (v_scope)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
                                               'name', regexp_replace(f.name, '^#\d+\s*', ''))
                            order by (case when f.home_number ~ '^\d+$' then f.home_number::int end) nulls last, f.name, f.id),
                  '[]'::jsonb)
    into v_homes
    from public.facility f
   where f.id = any (v_scope);

  if v_week < public.overseer__week_start(v_floor) then
    v_nt := 'My Reports starts from the week of ' || to_char(v_floor, 'FMMon FMDD, YYYY') || '.';
  elsif v_week > v_cur then
    v_nt := 'This week has not started yet.';
  end if;

  if v_nt is null and not public.walkthrough_visit__enforce() then
    v_nt_vis := 'The guided visit is not switched on yet, so arrival, departure and visit minutes are not collected.';
  end if;

  -- 1. late or undone tasks due this week (same counting as the executive accountability report)
  if v_nt is null then
    select coalesce(jsonb_agg(jsonb_build_object(
             'ref_id', s.task_id, 'title', s.title, 'home_number', s.home_number, 'home_name', s.home_name,
             'due_date', s.due_date, 'days_late', s.eff_late,
             'bucket', case when s.eff_late between 1 and 7 then '1-7 days late (first week)'
                            when s.eff_late between 8 and 14 then '8-14 days late (second week)'
                            else '15+ days late (later)' end,
             'outcome', case when s.first_submitted_at is null and s.status in ('pending', 'rework') then 'Not done'
                             when s.status = 'approved' then 'Done late'
                             when s.status = 'submitted' then 'Submitted late, waiting on review'
                             else 'Submitted late, sent back' end,
             'detail', 'Due ' || to_char(s.due_date, 'FMMon FMDD') || '; days counted to ' ||
                       case when s.first_submitted_at is not null then 'your submit on ' || to_char(s.first_submitted_at at time zone 'America/Los_Angeles', 'FMMon FMDD')
                            when s.closed_at is not null then 'close on ' || to_char(s.closed_at at time zone 'America/Los_Angeles', 'FMMon FMDD')
                            else 'today' end)
             order by s.due_date, s.eff_late desc, s.title, s.task_id), '[]'::jsonb)
      into v_t_rows
      from (
        select m.task_id, m.title, m.due_date, m.status, m.first_submitted_at, m.closed_at,
               f.home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name,
               case when m.first_submitted_at is null then m.days_late
                    else greatest(0, m.days_late - greatest(0,
                           (case when m.closed_at is not null then (m.closed_at at time zone 'America/Los_Angeles')::date else v_today end)
                           - (m.first_submitted_at at time zone 'America/Los_Angeles')::date)) end as eff_late
          from public.v_task_metrics m
          join public.task t on t.id = m.task_id
          left join public.facility f on f.id = t.facility_id
         where m.assignee = v_uid
           and m.status <> 'cancelled'
           and m.due_date between v_week and v_end
           and ((t.facility_id is null and p_facility_id is null)
                or (t.facility_id = any (v_scope) and (p_facility_id is null or t.facility_id = p_facility_id)))
      ) s
     where s.eff_late >= 1;
  end if;

  -- 2 and 3. her visits this week. A practice walkthrough has no home and a visit row needs one (walkthrough_visit.facility_id is NOT NULL,
  -- copied from the walkthrough), so a practice visit cannot exist; the join still leaves practice out as a guard.
  if v_nt is null and v_nt_vis is null then
    select coalesce(jsonb_agg(jsonb_build_object(
             'ref_id', x.id, 'home_number', x.home_number, 'home_name', x.home_name, 'visit_date', x.visit_date,
             'stayed_minutes', case when x.actual_minutes is null then null else round(x.actual_minutes) end,
             'allowed_minutes', round(x.allowed_minutes), 'grace_minutes', round(x.grace_minutes),
             'reason', coalesce(case x.reason_code when 'licensing_visit' then 'Licensing visit'
                                                   when 'resident_emergency_awol' then 'Resident emergency or AWOL'
                                                   when 'staff_shortage' then 'Staff shortage'
                                                   when 'forgot_to_check_out' then 'Forgot to check out'
                                                   when 'other' then 'Other' end
                                || coalesce(' - ' || nullif(left(x.reason_text, 300), ''), ''), 'Not recorded'),
             'detail', case when x.actual_minutes is null then 'Not checked out'
                            else 'Stayed ' || round(x.actual_minutes)::text || ' min, allowed ' || round(x.allowed_minutes)::text
                                 || ' (+' || round(x.grace_minutes)::text || ' grace)'
                                 || case when coalesce(x.minutes_reliable, false) then '' else '; minutes not reliable (late check-out)' end end)
             order by x.visit_date, x.arrival_at, x.id) filter (where x."over"), '[]'::jsonb),
           coalesce(sum(x.actual_minutes) filter (where x.counted), 0),
           coalesce(sum(x.allowed_minutes) filter (where x.counted), 0),
           count(*) filter (where x.counted),
           count(*) filter (where not x.counted)
      into v_o_rows, v_m_stay, v_m_allow, v_m_cnt, v_m_skip
      from (
        select vi.id, vi.arrival_at, vi.actual_minutes, vi.allowed_minutes, vi.grace_minutes, vi.minutes_reliable, vi."over",
               vi.reason_code, vi.reason_text, vi.facility_id,
               (vi.arrival_at at time zone 'America/Los_Angeles')::date as visit_date,
               (vi.actual_minutes is not null and coalesce(vi.minutes_reliable, false)) as counted,
               f.home_number as home_number,
               regexp_replace(f.name, '^#\d+\s*', '') as home_name
          from public.walkthrough_visit vi
          join public.walkthrough w on w.id = vi.walkthrough_id
          left join public.facility f on f.id = vi.facility_id
         where vi.overseer_id = v_uid
           and public.overseer__week_start((vi.arrival_at at time zone 'America/Los_Angeles')::date) = v_week
           and not w.is_practice
           and vi.facility_id = any (v_scope)
           and (p_facility_id is null or vi.facility_id = p_facility_id)
      ) x;

    select coalesce(jsonb_agg(jsonb_build_object(
             'facility_id', h.facility_id, 'home_number', h.home_number, 'home_name', h.home_name,
             'visits', h.visits, 'not_counted', h.not_counted,
             'stayed_minutes', round(h.stay), 'allowed_minutes', round(h.allow))
             order by (case when h.home_number ~ '^\d+$' then h.home_number::int end) nulls last, h.home_name, h.facility_id), '[]'::jsonb)
      into v_m_homes
      from (
        select vi.facility_id, f.home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name,
               count(*) filter (where vi.actual_minutes is not null and coalesce(vi.minutes_reliable, false)) as visits,
               count(*) filter (where not (vi.actual_minutes is not null and coalesce(vi.minutes_reliable, false))) as not_counted,
               coalesce(sum(vi.actual_minutes) filter (where vi.actual_minutes is not null and coalesce(vi.minutes_reliable, false)), 0) as stay,
               coalesce(sum(vi.allowed_minutes) filter (where vi.actual_minutes is not null and coalesce(vi.minutes_reliable, false)), 0) as allow
          from public.walkthrough_visit vi
          join public.walkthrough w on w.id = vi.walkthrough_id
          join public.facility f on f.id = vi.facility_id
         where vi.overseer_id = v_uid and not w.is_practice
           and public.overseer__week_start((vi.arrival_at at time zone 'America/Los_Angeles')::date) = v_week
           and vi.facility_id = any (v_scope)
           and (p_facility_id is null or vi.facility_id = p_facility_id)
         group by vi.facility_id, f.home_number, f.name
      ) h;
  end if;

  return jsonb_build_object(
    'ok', true,
    'week_start', v_week, 'week_end', v_end, 'current_week', v_cur, 'start_week', public.overseer__week_start(v_floor),
    'facility_id', p_facility_id, 'include_test', v_incl,
    'homes', v_homes,
    'tasks', jsonb_build_object(
      'state', case when v_nt is not null then 'not_tracked' when jsonb_array_length(v_t_rows) = 0 then 'none' else 'rows' end,
      'note',  case when v_nt is not null then v_nt when jsonb_array_length(v_t_rows) = 0 then 'No task due this week was late or left undone.' end,
      'rows',  v_t_rows),
    'visits_over', jsonb_build_object(
      'state', case when coalesce(v_nt, v_nt_vis) is not null then 'not_tracked' when jsonb_array_length(v_o_rows) = 0 then 'none' else 'rows' end,
      'note',  case when coalesce(v_nt, v_nt_vis) is not null then coalesce(v_nt, v_nt_vis) when jsonb_array_length(v_o_rows) = 0 then 'No visit went over its allowed time this week.' end,
      'rows',  v_o_rows),
    'visit_minutes', jsonb_build_object(
      'state', case when coalesce(v_nt, v_nt_vis) is not null then 'not_tracked' when v_m_cnt + v_m_skip = 0 then 'none' else 'rows' end,
      'note',  case when coalesce(v_nt, v_nt_vis) is not null then coalesce(v_nt, v_nt_vis) when v_m_cnt + v_m_skip = 0 then 'No visit was recorded this week.' end,
      'visits_counted', v_m_cnt, 'visits_not_counted', v_m_skip,
      'stayed_minutes', round(v_m_stay), 'allowed_minutes', round(v_m_allow),
      'homes', v_m_homes));
end
$fn$;

comment on function public.overseer_my_reports(date, uuid, boolean) is
  'Overseer only (42501 for anyone else, and for a home that is not hers). Read-only. Her own homes, one Pacific Monday week, counted from rule my_reports_start_week: late or undone tasks, visits over their allowed time, visit minutes. Home 5 is left out unless p_include_test; practice walkthroughs never appear. Scorecards are read through scorecard_list_for_home, not here.';

revoke all on function public.overseer_my_reports(date, uuid, boolean) from public;
revoke all on function public.overseer_my_reports(date, uuid, boolean) from anon;
grant execute on function public.overseer_my_reports(date, uuid, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
