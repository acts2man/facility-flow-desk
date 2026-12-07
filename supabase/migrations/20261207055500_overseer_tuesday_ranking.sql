-- Administrator Overseer: the Tuesday priority-home ranking (read-only).
--
-- ONE new function, public.overseer_tuesday_ranking(). It writes nothing, adds no table, column, policy, trigger or cron job, and does
-- not touch walkthrough_submit or any task logic. Rollback: supabase/rollbacks/20261207055500_rollback_overseer_tuesday_ranking.sql.
-- Proof: supabase/tests/overseer_tuesday_ranking/ (a live batch that always ends in RAISE EXCEPTION).
--
-- WHAT IT ANSWERS. For the signed-in overseer's own homes, for the current Pacific Monday-based week:
--   * an "issue" is one walkthrough_answer whose status is 'needs_attention' or 'not_met' (the stored values; walkthrough_answer_status_check
--     allows only met / needs_attention / not_met / na). Met and na do not count. Every issue counts one, whatever its item.
--   * the walkthrough that counts for a home is HER submitted, non-practice walkthrough whose week_start is this week's Monday. A draft, a
--     cancelled one and a practice one (facility_id is null) never count. walkthrough_one_per_home_week allows at most one non-cancelled,
--     non-practice walkthrough per (overseer, home, week_start), so there is nothing to choose between. week_start is the Monday of the
--     walkthrough_date (walkthrough_start), so a late or holiday-shifted walkthrough counts for the week its date falls in, and a
--     walkthrough dated in an earlier week does not count for this one.
--   * each issue is counted under its item's bucket (walkthrough_item.bucket: health_safety / licensing_compliance / other).
--   * ranked homes (those with a submitted walkthrough) sort by health_safety issues, then licensing_compliance, then other (all most
--     first), then the LOWEST home number. Rank 1 is first. The two highest-ranked homes are the Tuesday priority homes; the rest are
--     Wednesday. With two or fewer ranked homes every ranked home is a priority home.
--   * a home with NO submitted walkthrough this week is not ranked. It is returned separately, in home-number order, as "needed".
--   * MAR check results are not read at all.
--
-- ACCESS. Only a login whose role is home_overseer (overseer__is_overseer()). Anyone else, leadership and anon included, is refused with
-- 42501 and gets no data. She sees only her own homes (overseer__my_homes()), limited to the same homes her Today list shows
-- (active main homes with a numeric home number). Nothing here lets her reorder anything; the order is computed.
--
-- SECURITY DEFINER because overseer__my_homes() / overseer__is_overseer() are not executable by signed-in logins; the role test is the
-- first statement. PUBLIC and anon are revoked; authenticated and service_role may execute (the same grants as overseer_today()).

create or replace function public.overseer_tuesday_ranking()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_ws date := public.overseer__week_start(public.overseer__today());
  v_uid uuid := auth.uid();
  v_out jsonb;
begin
  if not public.overseer__is_overseer() then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;

  with homes as (
    select f.id, f.home_number::int as hn, regexp_replace(f.name, '^#\d+\s*', '') as nm
      from public.facility f
     where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
       and f.id in (select public.overseer__my_homes())
  ), wt as (
    -- her submitted, non-practice walkthrough for this week (distinct on only as a guard; the unique index already allows one)
    select distinct on (w.facility_id) w.id, w.facility_id
      from public.walkthrough w
     where w.overseer_id = v_uid and not w.is_practice and w.status = 'submitted'
       and w.facility_id is not null and w.week_start = v_ws
     order by w.facility_id, w.submitted_at desc nulls last, w.created_at desc
  ), cnt as (
    select wt.facility_id,
           count(*) filter (where coalesce(i.bucket, 'other') = 'health_safety')        as hs,
           count(*) filter (where coalesce(i.bucket, 'other') = 'licensing_compliance') as lic,
           count(*) filter (where coalesce(i.bucket, 'other') not in ('health_safety', 'licensing_compliance')) as oth
      from wt
      join public.walkthrough_answer a on a.walkthrough_id = wt.id and a.status in ('needs_attention', 'not_met')
      join public.walkthrough_item i on i.id = a.item_id
     group by wt.facility_id
  ), per as (
    select h.id, h.hn, h.nm, (wt.id is not null) as submitted,
           coalesce(c.hs, 0) as hs, coalesce(c.lic, 0) as lic, coalesce(c.oth, 0) as oth
      from homes h
      left join wt on wt.facility_id = h.id
      left join cnt c on c.facility_id = h.id
  ), ranked as (
    select p.*, row_number() over (order by p.hs desc, p.lic desc, p.oth desc, p.hn asc, p.id) as rk
      from per p where p.submitted
  ), shaped as (
    select r.id, r.hn, r.rk, 'ranked'::text as grp,
           jsonb_build_object('facility_id', r.id, 'home_number', r.hn, 'name', r.nm, 'rank', r.rk,
             'health_safety', r.hs, 'licensing_compliance', r.lic, 'other', r.oth, 'issues', r.hs + r.lic + r.oth) as j
      from ranked r
    union all
    select p.id, p.hn, null::bigint, 'needed',
           jsonb_build_object('facility_id', p.id, 'home_number', p.hn, 'name', p.nm, 'rank', null)
      from per p where not p.submitted
  )
  select jsonb_build_object(
    'ok', true,
    'week_start', v_ws,
    'homes_total', (select count(*) from per),
    'tuesday', jsonb_build_object(
      'needed',   coalesce((select jsonb_agg(s.j order by s.hn, s.id) from shaped s where s.grp = 'needed'), '[]'::jsonb),
      'priority', coalesce((select jsonb_agg(s.j order by s.rk)       from shaped s where s.grp = 'ranked' and s.rk <= 2), '[]'::jsonb),
      'mar_checks', true),
    'wednesday', coalesce((select jsonb_agg(s.j order by s.rk)          from shaped s where s.grp = 'ranked' and s.rk > 2), '[]'::jsonb))
  into v_out;

  return v_out;
end
$fn$;

comment on function public.overseer_tuesday_ranking() is
  'Overseer only (42501 for anyone else). Read-only. Her own homes, current Pacific Monday week: needed (no submitted walkthrough) first, then the top two homes by health_safety, licensing_compliance, other issue counts (ties: lowest home number) as Tuesday priority; the rest Wednesday. An issue is an answer marked needs_attention or not_met. MAR results are not read.';

revoke all on function public.overseer_tuesday_ranking() from public;
revoke all on function public.overseer_tuesday_ranking() from anon;
grant execute on function public.overseer_tuesday_ranking() to authenticated, service_role;

notify pgrst, 'reload schema';
