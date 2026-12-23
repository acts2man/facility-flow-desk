-- Overseer duties are issued BEFORE their due day (owner rule, Troy 2026-12-16).
--
-- "Walkthroughs issue out the Friday before, and scorecards are supposed to issue out the day before", and each is usable on its due
-- day. Before this file nothing showed an overseer a duty before its due day: the duty engine writes its "due today" reminder on the
-- due day only (and as a system_alert, which the overseer's screens do not list), and her Today tab shows only THIS week's walkthrough.
--
-- What this adds:
--   1. rhythm.<duty>.issue_work_days_before (a whole number of WORK days, 0-5). Seeded as 1 for rhythm.walkthrough (due Monday ->
--      issued the Friday before) and rhythm.scorecard (due Friday -> issued Thursday). Missing or malformed reads as 0, which means
--      "shown on the due day only". Holidays are skipped the same way as everywhere else (prev_work_day_on_or_before()).
--      Seeded only where the key is not already there, so a value Troy changes later is never put back.
--   2. public.overseer_upcoming_duties(p_today default null): READ-ONLY list for the signed-in overseer of every walkthrough, MAR check
--      and scorecard that has been issued and is not submitted yet, from its issue date through its due date, for the homes she works
--      (overseer__work_homes(), so cover homes too). Each row says when it is due, when it was issued and from when it can be started
--      (a walkthrough counts for the week of the day it is done, so next Monday's walkthrough can be started on Monday, not Friday).
--      A MAR check or scorecard is listed only while its page switch (page_open.mar_check / page_open.scorecard) is "true".
--
-- What this does NOT change: the duty engine (overseer_duty_engine) and every rule it reads. Its due-day reminder and the Team Lead
-- (day 1) and Home Director (day 2) late alerts are still counted from the DUE date, never from the issue date. No task, no alert,
-- no e-mail, no cron job. No table, policy or grant other than EXECUTE on the new function.
--
-- Access: overseers only (overseer__is_overseer(), 42501 otherwise); PUBLIC and anon revoked, authenticated may execute.
-- p_today is for proofs and previews: it only moves the date the list is worked out for, it never widens whose homes are read.

-- -- 1. the issue rule -----------------------------------------------------------------------------------------------------------
update public.overseer_rule
   set value = value || jsonb_build_object('issue_work_days_before', 1),
       note = coalesce(note, '') || case when coalesce(note, '') = '' then '' else ' ' end
              || 'issue_work_days_before = work days before the due day that the duty is issued (shown to the overseer).',
       updated_at = now()
 where key in ('rhythm.walkthrough', 'rhythm.scorecard')
   and jsonb_typeof(value) = 'object'
   and not (value ? 'issue_work_days_before');

-- -- 2. rule readers (internal) ----------------------------------------------------------------------------------------------------
-- Work days before the due day a duty is issued; 0 when missing or not a whole number from 0 to 5.
create or replace function public.overseer__duty_issue_days(p_duty text)
returns integer
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r jsonb := public.overseer__duty_rule('rhythm.' || p_duty);
  v numeric;
begin
  if r is null or jsonb_typeof(r) <> 'object' or coalesce(jsonb_typeof(r -> 'issue_work_days_before'), '') <> 'number' then
    return 0;
  end if;
  v := (r ->> 'issue_work_days_before')::numeric;
  if v <> trunc(v) or v < 0 or v > 5 then return 0; end if;
  return v::integer;
end;
$$;

-- The issue date: p_n work days before p_due (holidays and weekends skipped). p_n = 0 -> the due date itself.
create or replace function public.overseer__duty_issue_date(p_due date, p_n integer)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := p_due;
  i integer;
begin
  if p_due is null then return null; end if;
  for i in 1 .. greatest(coalesce(p_n, 0), 0) loop
    d := public.prev_work_day_on_or_before(d - 1);
  end loop;
  return d;
end;
$$;

revoke all on function public.overseer__duty_issue_days(text)         from public, anon, authenticated, service_role;
revoke all on function public.overseer__duty_issue_date(date, integer) from public, anon, authenticated, service_role;

-- -- 3. the overseer's list ----------------------------------------------------------------------------------------------------------
create or replace function public.overseer_upcoming_duties(p_today date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  date := coalesce(p_today, public.overseer__today());
  v_items  jsonb := '[]'::jsonb;
  v_duty   text;
  v_label  text;
  v_k      integer;
  v_ws     date;
  v_due    date;
  v_issue  date;
  v_from   date;
  v_mw     numeric;
  v_done   integer;
  v_rules  jsonb;
  h        record;
begin
  if not public.overseer__is_overseer() then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if not public.overseer__portal_open() then
    return jsonb_build_object('ok', true, 'today', v_today, 'items', '[]'::jsonb);
  end if;

  foreach v_duty in array array['walkthrough', 'mar_check', 'scorecard'] loop
    if v_duty = 'mar_check' and coalesce(public.overseer__duty_rule('page_open.mar_check') #>> '{}', '') <> 'true' then continue; end if;
    if v_duty = 'scorecard' and coalesce(public.overseer__duty_rule('page_open.scorecard') #>> '{}', '') <> 'true' then continue; end if;
    v_label := case v_duty when 'walkthrough' then 'Walkthrough' when 'mar_check' then 'MAR check' else 'Scorecards' end;

    for v_k in 0 .. 1 loop
      v_ws  := public.overseer__week_start(v_today) + 7 * v_k;
      v_due := public.overseer__duty_due(v_duty, v_ws);
      if v_due is null then continue; end if;
      v_issue := public.overseer__duty_issue_date(v_due, public.overseer__duty_issue_days(v_duty));
      if v_today < v_issue or v_today > v_due then continue; end if;

      -- from when it can be started: a walkthrough counts for the week of the day it is done; a MAR check opens on its window day
      v_from := v_ws;
      if v_duty = 'mar_check' then
        v_rules := public.overseer__duty_rule('rhythm.mar_check');
        if coalesce(jsonb_typeof(v_rules -> 'window_start_weekday'), '') = 'number' then
          v_mw := (v_rules ->> 'window_start_weekday')::numeric;
          if v_mw = trunc(v_mw) and v_mw between 1 and 7 then v_from := v_ws + (v_mw::integer - 1); end if;
        end if;
      end if;

      for h in
        select f.id, btrim(f.home_number) as hn, regexp_replace(f.name, '^#\d+\s*', '') as nm
          from public.facility f
         where f.id in (select public.overseer__work_homes())
           and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
           and f.name !~* 'practice'
         order by f.home_number::integer
      loop
        if public.overseer__duty_submitted(v_duty, h.id, v_ws) then continue; end if;
        v_done := null;
        if v_duty = 'scorecard' then
          select count(distinct s.kind) into v_done from public.scorecard s
           where s.facility_id = h.id and s.week_start = v_ws and s.status = 'submitted'
             and not coalesce(s.is_practice, false) and s.kind in ('resident', 'facility', 'staff');
        end if;
        v_items := v_items || jsonb_build_object(
          'duty', v_duty, 'label', v_label,
          'facility_id', h.id, 'home_number', h.hn, 'home_name', h.nm,
          'week_start', v_ws, 'due_date', v_due, 'issued_on', v_issue, 'usable_from', v_from,
          'usable_now', v_today >= v_from,
          'state', case when v_today = v_due then 'due_today' else 'upcoming' end,
          'parts_done', v_done, 'parts_total', case when v_duty = 'scorecard' then 3 end);
      end loop;
    end loop;
  end loop;

  return jsonb_build_object('ok', true, 'today', v_today, 'items', v_items);
end;
$$;

revoke all on function public.overseer_upcoming_duties(date) from public, anon;
grant execute on function public.overseer_upcoming_duties(date) to authenticated;
