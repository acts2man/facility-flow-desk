-- READ-ONLY dry run of the overseer duty engine (migration 20261207051500) as ONE SELECT, for the live database where the
-- engine is not installed. It writes nothing, creates nothing, changes no switch and sends nothing.
-- It reads: overseer_rule (the live settings), user_profile / functional_assignment / user_facility_access / facility (who and
-- which homes), walkthrough / mar_check / scorecard (what is submitted), system_alert (keys that already exist), and calls the
-- EXISTING live helpers is_work_day(), add_work_days(), recurring_task_shift(), overseer__week_start().
-- It is a port of overseer_duty_engine(true, date), proved equal to it row for row by scripts/verify-overseer-duty-engine-sql.sh
-- (the "port" step) over every day of a six-week range and several rule variations. The list of days is the VALUES list below.
-- Output columns match the engine's: action, duty, level, week, due, level_date, overseer, home, recipient, key.
-- Level: reminder (to the overseer), day1 (to the day1 role), day2 (to the day2 role). Only 'would create' rows would be written.
with
dates(d) as (select unnest(/*DATES-BEGIN*/ array[date '2026-12-07'] /*DATES-END*/)),
rules as (select key, value from public.overseer_rule),
la as (select (select value from rules where key = 'late_alert') as v),
roles as (
  select nullif(btrim(v ->> 'day1_role'), '') as role1, nullif(btrim(v ->> 'day2_role'), '') as role2,
         coalesce(nullif(btrim(v ->> 'day1_label'), ''), nullif(btrim(v ->> 'day1_role'), '')) as label1,
         coalesce(nullif(btrim(v ->> 'day2_label'), ''), nullif(btrim(v ->> 'day2_role'), '')) as label2,
         coalesce(v ->> 'day1_scope', '') as scope1, coalesce(v ->> 'day2_scope', '') as scope2
    from la
),
okroles as (
  select r.*,
         (r.role1 is not null and r.scope1 = 'all' and exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                                                                where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = r.role1)) as ok1,
         (r.role2 is not null and r.scope2 = 'all' and exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                                                                where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = r.role2)) as ok2
    from roles r
),
duties(duty, dn, gate_r_key, gate_l_key) as (values
  ('walkthrough', 'walkthrough', 'walkthrough_late_start_week', 'walkthrough_late_start_week'),
  ('mar_check',   'MAR check',   'mar_check_first_week',        'late_flags_start_week'),
  ('scorecard',   'scorecard',   'late_flags_start_week',       'late_flags_start_week')),
dr as (
  select d.duty, d.dn,
         (select value from rules where key = 'rhythm.' || d.duty) as rule,
         case when (select value from rules where key = d.gate_r_key) #>> '{}' ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'
               and jsonb_typeof((select value from rules where key = d.gate_r_key)) = 'string'
              then ((select value from rules where key = d.gate_r_key) #>> '{}')::date end as gate_r,
         case when (select value from rules where key = d.gate_l_key) #>> '{}' ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'
               and jsonb_typeof((select value from rules where key = d.gate_l_key)) = 'string'
              then ((select value from rules where key = d.gate_l_key) #>> '{}')::date end as gate_l
    from duties d
),
dn as (  -- the numbers behind each rule, extracted only when the JSON type is right (no cast can fail)
  select duty, dn, gate_r, gate_l, rule,
         case when jsonb_typeof(rule) = 'object' and jsonb_typeof(rule -> 'weekday') = 'number' then (rule ->> 'weekday')::numeric end as wdn,
         case when jsonb_typeof(rule) = 'object' and jsonb_typeof(rule -> 'late1') = 'number' then (rule ->> 'late1')::numeric end as a,
         case when jsonb_typeof(rule) = 'object' and jsonb_typeof(rule -> 'late2') = 'number' then (rule ->> 'late2')::numeric end as b
    from dr
),
dv as (  -- validated rule parts; NULL means "invalid, the engine skips this duty"
  select duty, dn, gate_r, gate_l,
         case when wdn = trunc(wdn) and wdn between 1 and 7 then wdn::integer end as wd,
         case when jsonb_typeof(rule) = 'object' and (rule ->> 'holiday_shift') in ('next', 'previous') then rule ->> 'holiday_shift' end as shift,
         case when a = trunc(a) and b = trunc(b) and a >= 1 and b >= a and b <= 30 then a::integer end as late1,
         case when a = trunc(a) and b = trunc(b) and a >= 1 and b >= a and b <= 30 then b::integer end as late2
    from dn
),
weeks as (
  select dt.d as today, v.duty, v.dn, v.gate_r, v.gate_l, k.k,
         public.overseer__week_start(dt.d) + 7 * k.k as wk,
         v.late1, v.late2, v.wd, v.shift
    from dates dt
    join generate_series(-1, 1) as k(k) on true
    join dv v on v.wd is not null and v.shift is not null and v.late1 is not null and v.gate_r is not null and v.gate_l is not null
   where public.is_work_day(dt.d)
),
due as (
  select w.*, public.recurring_task_shift(w.wk + (w.wd - 1), w.shift) as due from weeks w
),
due2 as (
  select x.*, public.overseer__week_start(x.due) as dueweek,
         public.add_work_days(x.due, x.late1) as l1, public.add_work_days(x.due, x.late2) as l2
    from due x
),
act as (
  select x.*, o.ok1, o.ok2, o.role1, o.role2, o.label1, o.label2,
         (x.today = x.due and x.dueweek >= x.gate_r) as a0,
         (o.ok1 and x.today >= x.l1 and x.dueweek >= x.gate_l) as a1,
         (o.ok2 and x.today >= x.l2 and x.dueweek >= x.gate_l) as a2
    from due2 x cross join okroles o
),
ovs as (
  select up.id, up.email, up.created_at,
         coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), 'An overseer') as nm
    from public.user_profile up
   where coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
     and md5(lower(btrim(coalesce(up.email, '')))) <> '445ec7f70855f15de1b5cd70e889e21e'
     and exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
),
homes as (   -- the body of overseer__my_homes(), per overseer (read from live and compared by the proof), then the engine's own filters
  select o.id as uid, f.id as facility_id, btrim(f.home_number) as home_number, regexp_replace(f.name, '^#\d+\s*', '') as home_name
    from ovs o
    join public.user_facility_access u on u.user_id = o.id or lower(coalesce(u.user_email, '')) = lower(coalesce(o.email, '~'))
    join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
   where nullif(btrim(f.home_number), '') is not null
   group by o.id, f.id, f.home_number, f.name
),
homes_ok as (select * from homes h where h.home_number <> all (array['5']) and h.home_name !~* 'practice'),
cand as (
  select a.*, o.id as oid, o.nm, o.created_at, h.facility_id, h.home_number, h.home_name, lv.lv
    from act a
    join ovs o on true
    join homes_ok h on h.uid = o.id
    join generate_series(0, 2) as lv(lv) on (lv.lv = 0 and a.a0) or (lv.lv = 1 and a.a1) or (lv.lv = 2 and a.a2)
   where not case a.duty
               when 'walkthrough' then exists (select 1 from public.walkthrough w where w.facility_id = h.facility_id and w.week_start = a.wk and w.status = 'submitted' and not coalesce(w.is_practice, false))
               when 'mar_check'   then exists (select 1 from public.mar_check m where m.facility_id = h.facility_id and m.week_start = a.wk and m.status = 'submitted' and not coalesce(m.is_practice, false))
               else (select count(distinct s.kind) from public.scorecard s where s.facility_id = h.facility_id and s.week_start = a.wk and s.status = 'submitted'
                        and not coalesce(s.is_practice, false) and s.kind in ('resident', 'facility', 'staff')) = 3
             end
),
keyed as (
  select c.*, (case c.lv when 0 then 'reminder' when 1 then 'day1' else 'day2' end) as lname,
         (case c.lv when 0 then c.due when 1 then c.l1 else c.l2 end) as ldate,
         (case c.lv when 0 then c.nm when 1 then c.label1 || ' (' || c.role1 || ')' else c.label2 || ' (' || c.role2 || ')' end) as recipient
    from cand c
)
select (case when exists (select 1 from public.system_alert sa where sa.context_key = k.key) then 'skipped: already created' else 'would create' end) as o_action,
       k.duty as o_duty, k.lname as o_level, k.wk as o_week, k.due as o_due, k.ldate as o_level_date,
       k.nm as o_overseer, k.home_number as o_home, k.recipient as o_recipient, k.key as o_key, k.today as for_day
  from (select kk.*, 'overseer_duty:' || kk.lname || ':' || kk.duty || ':' || kk.wk::text || ':' || kk.facility_id::text || ':' || kk.oid::text as key from keyed kk) k
 order by k.today, k.duty, k.wk, k.lv, case when k.home_number ~ '^\d+$' then k.home_number::integer end, k.home_number, k.created_at, k.oid;
