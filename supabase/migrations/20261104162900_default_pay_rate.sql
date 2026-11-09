-- One default pay rate per person, optional per-home overrides
-- (owner decisions, Troy, 2026-11-04).
--
-- RATE LOOKUP ORDER, unchanged in meaning and still resolved in exactly one
-- place, public.payout_rate_at_home():
--   1. the person's ACTIVE staff_role_assignment row at that home, when it
--      carries a rate (the "different rate at this home" override);
--   2. else staff.pay_rate / staff.pay_rate_type, the person's DEFAULT,
--      which applies at every home;
--   3. else NULL ("no pay rate").
-- A home row whose pay_rate is NULL "uses the default". It is NOT deleted:
-- the row also records where the person works.
--
-- What this migration does:
--   1. payout_rate_at_home / payout_rate_type_at_home: the SECURITY DEFINER
--      callers that do their own access check (owner postgres) may read them;
--      the basis (daily/monthly) now comes only from a home row that carries
--      a rate, else the default.
--   2. create_extra_days_payout, check_orphaned_timesheet_links,
--      check_ach_enrollment_gaps read the rate from payout_rate_at_home
--      instead of keeping their own rule (staff.pay_rate alone, or a direct
--      role-row join).
--      generate_disbursement_batch already reads both helpers; its two other
--      reads of staff_role_assignment pick WHICH home a monthly worker is paid
--      from and whether a role row exists at a home. Neither reads a rate value,
--      and this migration changes no non-caregiver row, so it is unchanged.
--   3. get_period_payout_preview: each unapproved line now also carries
--      timecard_id, group (not_on_board / rejected / waiting), reason, board
--      and rejection_note. No count and no amount changes.
--   4. New, report-only, payroll tier (can_run_payout) only:
--      payout_prep_window(), get_missing_pay_rates(), get_timecard_overlaps().
--   5. Data, ACTIVE caregivers only (staff.status = 'active', active
--      staff_role = 'caregiver' rows):
--      a. staff default blank and every caregiver home row carries the same
--         rate and basis -> the default is set to it;
--      b. a home row equal to the default -> pay_rate / pay_rate_type NULL
--         ("uses default"), unless another active row at that home (any role)
--         carries a different rate;
--      c. STOPS (raises, nothing applied) if a caregiver's home rows disagree,
--         or the default is already set and differs from them;
--      d. STOPS if any (worker, home) rate or basis that resolved BEFORE this
--         migration resolves differently after it. Only pairs that had NO
--         rate before may change (they gain the new default).
--      Non-caregiver rows and inactive staff are not touched.
--
-- Dry run: supabase/tests/default_pay_rate/01_rollback_test.sql.


-- ── 0. Snapshot with the OLD rule, before anything below is replaced ─────────
-- An inline copy of the two helpers exactly as they are before this migration
-- (their own gate would return no rows here). Used ONLY by check d at the end,
-- so the check also covers the change to the helpers themselves, not just the
-- data step. Not a second definition: it is dropped at commit.
CREATE TEMP TABLE _dpr_old ON COMMIT DROP AS
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate,
         (array_agg(sra.pay_rate_type ORDER BY sra.pay_rate DESC NULLS LAST, sra.id))[1] AS pay_rate_type
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active' AND sra.staff_id IS NOT NULL AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id, f.id AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       COALESCE(rr.pay_rate_type, st.pay_rate_type) AS pay_rate_type
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id;

-- ── 1. The one rate definition ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate numeric, rate_source text)
 LANGUAGE sql
 STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate IS NOT NULL THEN 'staff'
            END AS rate_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id
 -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Every SQL caller (generate_disbursement_batch,
 -- get_outstanding_payouts, get_period_payout_preview) is already tier-only.
 --
 -- current_user = 'postgres' (added 2026-11-04): the SECURITY DEFINER
 -- functions that need a rate (create_extra_days_payout,
 -- check_orphaned_timesheet_links, check_ach_enrollment_gaps) run as their
 -- owner, postgres, and each does its own access check first. Before this they
 -- kept their own copies of the rate rule (staff.pay_rate alone, or a direct
 -- staff_role_assignment join) because this gate shut them out. A signed-in
 -- caller of this function is never postgres, so nobody new sees a rate.
 WHERE (SELECT public.can_run_payout()) OR current_user = 'postgres';
$function$;

CREATE OR REPLACE FUNCTION public.payout_rate_type_at_home()
 RETURNS TABLE(staff_id uuid, facility_id uuid, pay_rate_type text, rate_type_source text)
 LANGUAGE sql
 STABLE
AS $function$
WITH role_type AS (
  SELECT sra.staff_id, sra.facility_id,
         (array_agg(sra.pay_rate_type
                    ORDER BY sra.pay_rate DESC NULLS LAST, sra.id))[1] AS pay_rate_type
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     -- Only a row that carries a RATE can carry the basis. A home row with no
     -- rate means "uses the default" (2026-11-04), so its basis must come from
     -- the default too, never from a leftover type on that row.
     AND sra.pay_rate IS NOT NULL
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rt.pay_rate_type, st.pay_rate_type) AS pay_rate_type,
       CASE WHEN rt.pay_rate_type IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate_type IS NOT NULL THEN 'staff'
            END AS rate_type_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id
 -- Payroll tier only; anyone else, and a call with no signed-in user, gets
 -- zero rows. Its one SQL caller, generate_disbursement_batch, already
 -- refuses anyone outside the tier. current_user = 'postgres': see
 -- payout_rate_at_home (SECURITY DEFINER callers that check access first).
 WHERE (SELECT public.can_run_payout()) OR current_user = 'postgres';
$function$;


-- ── 2. Callers that kept their own copy of the rate rule ────────────────────

CREATE OR REPLACE FUNCTION public.create_extra_days_payout(p_staff_id uuid, p_llc_id text, p_days numeric, p_note text, p_period_start date, p_period_end date, p_created_by text DEFAULT NULL::text, p_service_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rate numeric; v_fac uuid; v_name text; v_amount numeric;
  v_adj_id uuid; v_batch_exists boolean; v_next_end date;
  v_uid uuid := auth.uid(); v_approver text;
begin
  -- WHO MAY (Troy, 2026-10-17): the payroll tier (can_run_payout: app_manager,
  -- executive_director, office_manager) for any caregiver; home_director and
  -- compliance_manager (Team Lead) only for a caregiver who works at one of
  -- their own homes (user_facility_access) in this LLC - the rule
  -- useAdjustmentScope already applies on /timesheets and /timecard-approval.
  -- "Works at" = a shift, an active role row or a timecard at that home.
  -- Everyone else, and a call with no signed-in user, is refused.
  if v_uid is null then
    raise exception 'Sign in to record an Extra Days payout.' using errcode = '42501';
  end if;
  if not (select public.can_run_payout()) then
    if not public._has_functional_role(array['home_director','compliance_manager']) then
      raise exception 'Not authorized to record Extra Days payouts.' using errcode = '42501';
    end if;
    if not exists (
      select 1
        from user_facility_access ufa
        join facility f on f.id = ufa.facility_id and f.llc_id = p_llc_id
       where (ufa.user_id = v_uid
              or lower(ufa.user_email) = (select lower(up.email) from user_profile up where up.id = v_uid))
         and (exists (select 1 from schedule_assignment sa
                       where sa.staff_id = p_staff_id and sa.facility_id = f.id)
              or exists (select 1 from staff_role_assignment sra
                          where sra.staff_id = p_staff_id and sra.facility_id = f.id
                            and sra.status = 'active')
              or exists (select 1 from timecard tc
                          where tc.staff_id = p_staff_id and tc.facility_id = f.id))) then
      raise exception 'You can only record Extra Days for staff at your own homes.' using errcode = '42501';
    end if;
  end if;
  -- approved_by is the signed-in user. p_created_by stays in the signature so
  -- existing callers still bind, but its value is ignored.
  select coalesce(nullif(btrim(up.display_name), ''),
                  nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''),
                  up.email)
    into v_approver from user_profile up where up.id = v_uid;
  v_approver := coalesce(v_approver, auth.jwt() ->> 'email', v_uid::text);
  if p_days is null or p_days <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Days must be greater than zero.');
  end if;
  if p_days > 14 then
    return jsonb_build_object('ok', false, 'error', 'More than 14 days is not a payout - check with the office.');
  end if;
  if coalesce(btrim(p_note), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'A note explaining the payout is required.');
  end if;
  if p_llc_id is null then
    return jsonb_build_object('ok', false, 'error', 'An LLC is required.');
  end if;

  if p_service_date is not null
     and (p_service_date < p_period_start or p_service_date > p_period_end) then
    return jsonb_build_object('ok', false, 'error',
      'That day (' || to_char(p_service_date, 'MM/DD/YYYY') || ') is outside the pay period '
      || to_char(p_period_start, 'MM/DD') || ' - ' || to_char(p_period_end, 'MM/DD/YYYY')
      || '. Pick a day inside the period, or change the period.');
  end if;

  select s.first_name || ' ' || s.last_name into v_name from staff s where s.id = p_staff_id;
  if v_name is null then
    return jsonb_build_object('ok', false, 'error', 'Caregiver not found.');
  end if;

  -- THE RATE comes from public.payout_rate_at_home, the one definition every
  -- payout path reads (home rate first, then the person's default). This
  -- function used to resolve its own (coalesce over a direct role-row join,
  -- non-deterministic among duplicate rows). The HOME is picked exactly as
  -- before: the latest scheduled day at a home in this LLC, else a home in
  -- this LLC where they hold an active role. Now deterministic.
  select sa.facility_id into v_fac
    from schedule_assignment sa
    join facility f on f.id = sa.facility_id and f.llc_id = p_llc_id
   where sa.staff_id = p_staff_id
   order by sa.service_date desc, sa.facility_id limit 1;
  select r.pay_rate into v_rate
    from public.payout_rate_at_home() r
   where r.staff_id = p_staff_id and r.facility_id = v_fac;

  if v_rate is null then
    select sra.facility_id into v_fac
      from staff_role_assignment sra
      join facility f on f.id = sra.facility_id and f.llc_id = p_llc_id
     where sra.staff_id = p_staff_id and sra.status = 'active'
     order by sra.is_primary desc nulls last, sra.facility_id limit 1;
    select r.pay_rate into v_rate
      from public.payout_rate_at_home() r
     where r.staff_id = p_staff_id and r.facility_id = v_fac;
  end if;

  if coalesce(v_rate, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'No pay rate on file for ' || v_name || ' at this LLC. The office needs to set it first.');
  end if;

  v_amount := round(v_rate * p_days, 2);

  insert into staff_payroll_adjustment
    (staff_id, llc_id, adjustment_type, amount, days_count, description,
     period_start, period_end, applied, approved_by, service_date)
  values
    (p_staff_id, p_llc_id, 'addition', v_amount, p_days,
     'Extra Days Payout - ' || fmt_days(p_days) || ' day'
       || case when p_days = 1 then '' else 's' end || '. ' || btrim(p_note),
     p_period_start, p_period_end, false, v_approver, p_service_date)
  returning id into v_adj_id;

  select exists (select 1 from disbursement_batch b
     where b.llc_id = p_llc_id and b.period_start = p_period_start
       and b.period_end = p_period_end and coalesce(b.status,'') <> 'void')
    into v_batch_exists;

  select min(pp.period_end) into v_next_end
    from pay_period pp where pp.period_start > p_period_end;

  return jsonb_build_object(
    'ok', true, 'adjustment_id', v_adj_id, 'staff', v_name,
    'days', p_days, 'llc_id', p_llc_id, 'already_batched', v_batch_exists,
    'service_date', p_service_date,
    'lands_on_period_end', case when v_batch_exists then v_next_end else p_period_end end,
    'message', case when v_batch_exists
      then 'This LLC has already been paid for that period. The payout will land on the period ending '
           || to_char(v_next_end,'Mon FMDD') || '. Tell ' || split_part(v_name,' ',1)
           || ', or run an off-cycle payment.'
      else 'This will pay on the period ending ' || to_char(p_period_end,'Mon FMDD') || '.' end);
end; $function$;

CREATE OR REPLACE FUNCTION public.check_orphaned_timesheet_links()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_n int := 0;
begin
  -- Payroll tier only (can_run_payout), plus the two callers with no signed-in
  -- user: the daily pg_cron job check-orphaned-timesheet-links (runs as
  -- postgres, no SET ROLE, no JWT) and a service-role call. Same guard as
  -- check_ach_enrollment_gaps / check_unbacked_paid_timecards. Anyone else is
  -- refused: this writes system_alert rows whose text carries a pay rate.
  if not (select public.can_run_payout())
     and not (auth.uid() is null
              and (current_setting('role') = 'service_role'
                   or (current_setting('role') = 'none' and session_user = 'postgres'))) then
    raise exception 'Not authorized to run the orphaned timesheet link check' using errcode = '42501';
  end if;
  -- A link marked 'used' means the portal accepted a submission: it is only set
  -- AFTER the timecard insert succeeds. So a used link with no timecard means a
  -- signed submission is GONE. Watches for the SYMPTOM, whatever the cause.
  --
  -- MATCHED ON staff_id + work_date ONLY — deliberately NOT facility_id.
  -- A caregiver is paid for a DAY, not for a home. When someone covers a home
  -- they were not scheduled at, the link carries the scheduled facility and the
  -- timecard carries the one they actually worked. Joining on facility_id read
  -- every one of those coverage shifts as a lost submission. On 2026-09-02 that
  -- was the ONLY row this function flagged (Asena Motubula, 08/15: link at
  -- #19 Villa Natomas, timecard at #25 Sacramento Senior Living, status paid) —
  -- a false positive, and very likely the same explanation for the 08/13
  -- "11 days / 5 caregivers / ~$3,390" report, whose missing audit_log delete
  -- entries were the tell that nothing was ever deleted.
  --
  -- A timecard filed against a different home than the board IS a real problem —
  -- it pays the wrong LLC — but it is a MISFILED submission, not a lost one, and
  -- it needs its own alert with its own message. It does not belong here.
  for r in
    select tl.id as link_id, tl.staff_id, sa.service_date, sa.facility_id,
           s.first_name||' '||s.last_name as worker,
           coalesce(l.dba_name, l.name) as company, f.name as home,
           tl.used_at, coalesce(rr.pay_rate,0) as rate
    from timesheet_link tl
    join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    join staff s on s.id = tl.staff_id
    join facility f on f.id = sa.facility_id
    join llc l on l.llc_id = coalesce(s.payout_llc_override, f.llc_id)
    -- The rate at the home on the link, from the one shared definition.
    left join public.payout_rate_at_home() rr
           on rr.staff_id = tl.staff_id and rr.facility_id = sa.facility_id
    where tl.used_at is not null
      and sa.service_date > current_date - 120
      and not exists (select 1 from timecard tc
                      where tc.staff_id = tl.staff_id
                        and tc.work_date = sa.service_date)
  loop
    v_n := v_n + 1;
    insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
      title, description, action_url, triggered_at, source_entity_type, escalation_status)
    values ('lost_timesheet_submission','workforce','critical',
      array['executive_director'],
      'lost_submission:'||r.link_id::text,
      'A signed timesheet has gone missing - '||r.worker,
      r.worker||' submitted for '||to_char(r.service_date,'FMDay FMMon FMDD')||' at '||r.home||
      ' ('||r.company||') and the link was consumed at '||
      to_char(r.used_at at time zone 'America/Los_Angeles','Mon DD HH12:MI AM')||
      ', but NO TIMECARD EXISTS for that day at ANY home. The submission was accepted and is '||
      'now gone. They will not be paid for this day - about $'||to_char(r.rate,'FM999999.00')||
      ' - unless it is entered by hand. The caregiver believes they have submitted it.',
      '/timesheets', now(), 'timesheet_link','none')
    on conflict do nothing;
  end loop;

  update system_alert a set resolved_at=now(), resolved_by='system',
    resolved_notes='A timecard now exists for this caregiver on this day.', updated_at=now()
  where a.context_key like 'lost_submission:%' and a.resolved_at is null
    and exists (
      select 1 from timesheet_link tl
      join schedule_assignment sa on sa.id=tl.schedule_assignment_id
      join timecard tc on tc.staff_id=tl.staff_id
                      and tc.work_date=sa.service_date
      where 'lost_submission:'||tl.id::text = a.context_key);

  return jsonb_build_object('ok',true,'orphaned_links',v_n);
end
$function$;

CREATE OR REPLACE FUNCTION public.check_ach_enrollment_gaps(p_dry_run boolean DEFAULT true)
 RETURNS TABLE(staff_id uuid, llc_id text, llc_name text, worker text, contact_email text, contact_phone text, days integer, exposure numeric, gap text, note text, account_last4 text, payday date, setup_by date, days_left integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare r record; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  -- Payroll tier only (can_run_payout), plus the two callers that have no
  -- signed-in user: the daily pg_cron job check-ach-enrollment-gaps-daily
  -- (runs as postgres, no SET ROLE, no JWT) and a service-role call. Inside
  -- SECURITY DEFINER current_user is always the owner, so the caller is read
  -- from the 'role' setting, which SET ROLE sets and a definer call leaves
  -- alone. Anyone else: a dry run gets zero rows; p_dry_run => false writes
  -- system_alert, so it is refused.
  if not (select public.can_run_payout())
     and not (auth.uid() is null
              and (current_setting('role') = 'service_role'
                   or (current_setting('role') = 'none' and session_user = 'postgres'))) then
    if not p_dry_run then
      raise exception 'Not authorized to run the ACH enrollment check' using errcode = '42501';
    end if;
    return;
  end if;
  drop table if exists _gaps;
  create temp table _gaps on commit drop as
  with horizon as (
    select p.period_start, p.period_end, p.pay_date from pay_period p
    where p.period_end >= v_today and p.period_start <= v_today + 21
  ),
  work_home as (
    select sa.staff_id sid, f.llc_id, sa.service_date wd, f.id fid
    from schedule_assignment sa join facility f on f.id=sa.facility_id
    where sa.service_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
    union
    select t.staff_id, f.llc_id, t.work_date, f.id
    from timecard t join facility f on f.id=t.facility_id
    where t.work_date between (select min(period_start) from horizon) and (select max(period_end) from horizon)
  ),
  -- One row per (worker, LLC, day) exactly as before, so the day count is
  -- unchanged; the day's rate is the one shared definition at the home(s)
  -- worked that day (the highest, if a day touches two homes).
  work as (
    select w.sid, w.llc_id, w.wd, max(rr.pay_rate) as rate
    from work_home w
    left join public.payout_rate_at_home() rr on rr.staff_id = w.sid and rr.facility_id = w.fid
    group by w.sid, w.llc_id, w.wd
  ),
  agg as (
    select w.sid, coalesce(s.payout_llc_override, w.llc_id) as llc,
           count(*)::int as ndays, coalesce(sum(w.rate),0)::numeric as exposure,
           max(w.wd) as last_day
    from work w join staff s on s.id=w.sid
    where s.status='active'
      and coalesce(s.notes,'') not ilike '%LIVE CHECK ONLY by owner decision%'
    group by 1,2
  ),
  dated as (
    select a.*, (select min(h.pay_date) from horizon h
                 where a.last_day between h.period_start and h.period_end) as payday
    from agg a
  )
  select d.sid, d.llc, d.ndays, d.exposure, d.last_day, d.payday,
         coalesce(l.dba_name, l.name) as llc_name,
         s.first_name||' '||s.last_name as worker,
         s.contact_email, s.contact_phone,
         e.status as enroll_status,
         e.submitted_on,
         (select max(x.account_last4) from staff_llc_ach_enrollment x where x.staff_id=d.sid) as known_last4,
         -- has the person been submitted at the bank ANYWHERE, even without a last-4 recorded?
         exists (select 1 from staff_llc_ach_enrollment x
                 where x.staff_id=d.sid and x.status in ('pending','active')) as submitted_somewhere,
         (select max(g)::date from generate_series(d.payday - 14, d.payday - 1, '1 day') g
          where extract(dow from g) between 1 and 5
            and (select count(*) from generate_series(g, d.payday - 1, '1 day') g2
                 where extract(dow from g2) between 1 and 5) >= 3) as setup_by
  from dated d
  join staff s on s.id=d.sid
  join llc l on l.llc_id=d.llc
  left join staff_llc_ach_enrollment e on e.staff_id=d.sid and e.llc_id=d.llc
  where e.status is distinct from 'active'
    and not exists (
      select 1 from timecard tc join facility f2 on f2.id=tc.facility_id
      join staff s3 on s3.id=d.sid
      where tc.staff_id=d.sid and tc.notes ilike '%ACH%'
        and coalesce(s3.payout_llc_override, f2.llc_id) = d.llc);

  if not p_dry_run then
    for r in select * from _gaps loop
      insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at, source_entity_type, escalation_status)
      values ('ach_enrollment_gap','banking',
        case when r.exposure >= 1000 then 'critical' else 'warning' end,
        array['executive_director'], 'ach_gap:'||r.sid::text||':'||r.llc,
        r.worker||' needs an ACH payee set up at '||r.llc_name,
        r.ndays||' day(s), about $'||to_char(r.exposure,'FM999999.00')||'. '||
        case when r.enroll_status = 'pending'
               then 'Already submitted at the bank'||coalesce(' on '||to_char(r.submitted_on,'Mon DD'),'')||
                    ' - waiting on approval. Nothing to do but confirm it clears.'
             when r.known_last4 is not null
               then 'Account ...'||r.known_last4||' is already approved at another company, so this is just adding the payee.'
             when r.submitted_somewhere
               then 'They have supplied banking details and been submitted elsewhere - just add the payee here.'
             else 'No bank account on file anywhere - collect their banking details first.' end||
        ' Payday is '||to_char(r.payday,'Mon DD')||'. Submit to the bank by '||
        to_char(r.setup_by,'Mon DD')||' ('||(r.setup_by - v_today)||' day(s) from today) or they get a live check.',
        '/ach-setup', now(), 'staff','none')
      on conflict do nothing;
    end loop;
    update system_alert a set resolved_at=now(), resolved_by='system',
      resolved_notes='ACH enrollment is now active at this company.', updated_at=now()
    where a.context_key like 'ach_gap:%' and a.resolved_at is null
      and not exists (select 1 from _gaps g where 'ach_gap:'||g.sid::text||':'||g.llc = a.context_key);
  end if;

  return query select g.sid, g.llc, g.llc_name, g.worker, g.contact_email, g.contact_phone,
                      g.ndays, g.exposure,
                      coalesce(g.enroll_status,'not set up'),
                      case when g.enroll_status = 'pending'
                             then 'Submitted to the bank'||coalesce(' '||to_char(g.submitted_on,'Mon DD'),'')||' - awaiting approval'
                           when g.known_last4 is not null
                             then 'has ...'||g.known_last4||' elsewhere - just add the payee'
                           when g.submitted_somewhere
                             then 'banking details supplied - just add the payee here'
                           else 'NO ACCOUNT ANYWHERE - chase banking details' end,
                      g.known_last4, g.payday, g.setup_by, (g.setup_by - v_today)::int
               from _gaps g order by g.exposure desc;
end; $function$;


-- ── 3. Payout Preview: three groups in the yellow box ───────────────────────

CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text, llc_unassigned boolean, open_days integer, open_dates date[], supplemental boolean, supplemental_note text, adjustment_lines jsonb, approved_days bigint, unconfirmed_days integer, unconfirmed_lines jsonb, unapproved_days integer, unapproved_lines jsonb, require_approved boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare s date; e date; v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_require boolean := coalesce(
    (select lower(btrim(c.value)) in ('on','true','enforce','1','yes')
       from app_config c
      where c.key = 'payout_require_approved_timecard'),
    false);
begin
  -- Payroll tier only (app_manager, executive_director, office_manager), the
  -- same check get_outstanding_payouts and the loan reads use. Anyone else,
  -- and a call with no signed-in user, gets zero rows.
  if not (select public.can_run_payout()) then
    return;
  end if;
  if p_start is null then select period_start, period_end into s,e from get_pay_period(); else s:=p_start; e:=p_end; end if;
  return query
  with tc as (
    select t.staff_id as sid, t.facility_id as fid, t.work_date as wd from timecard t
    where t.work_date between s and e
      and coalesce(t.is_time_off,false)=false
      and t.status = 'approved'
      and coalesce(t.pay_code,'regular') = 'regular'
  ),
  sched as (
    select sa.staff_id as sid, sa.facility_id as fid, sa.service_date as wd
    from schedule_assignment sa
    where sa.service_date between s and e
      and not exists (select 1 from timecard t2
                      where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)
  ),
  alldays as (
    select sid, fid, wd, 'timecard'::text src, 1 as paid from tc
    union all select sid, fid, wd, 'schedule'::text src,
                     case when v_require then 0 else 1 end from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names, ', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src, a.paid,
           er.pay_rate as r, st.payment_method as pm
    from alldays a
    join staff st on st.id = a.sid
    join facility f on f.id = a.fid
    -- THE PAY RATE, per day row and therefore per HOME: the same definition
    -- get_outstanding_payouts reads, public.payout_rate_at_home. It returns
    -- EXACTLY ONE ROW per (worker, home) -- the aggregation over the duplicate
    -- active role-assignment rows, and the fallback to staff.pay_rate,
    -- both happen in there -- so this join cannot fan out the day count.
    left join public.payout_rate_at_home() er
           on er.staff_id = a.sid and er.facility_id = a.fid
  ),
  agg as (
    select b.sid, b.w, b.ak, b.pl, b.pm,
           -- b.r is one number per (worker, HOME) now, not per worker, so it
           -- cannot be a GROUP BY key: a worker with two homes under one paying
           -- company would split into TWO rows -- the same fan-out in a
           -- different disguise. These four carry the rate instead, and
           -- `ranked` below turns them into the rate and the gross.
           count(distinct b.r)                 as rate_variants,
           min(b.r)                            as one_rate,
           count(*) filter (where b.r is null) as rateless_rows,
           sum(b.r) filter (where b.paid = 1)  as paid_rate_sum,
           string_agg(distinct b.loc, ', ') loc,
           count(*) filter (where b.paid = 1) d,
           count(*) filter (where b.src = 'timecard') ad,
           case when count(*) filter (where b.paid = 1) = 0 then 'schedule'
                when count(*) filter (where b.paid = 1 and b.src='timecard') = count(*) filter (where b.paid = 1) then 'timecard'
                when count(*) filter (where b.paid = 1 and b.src='schedule') = count(*) filter (where b.paid = 1) then 'schedule'
                else 'mixed' end as src
    from base b group by b.sid, b.w, b.ak, b.pl, b.pm
  ),
  ranked as (
    select a.*,
           -- THE RATE. One rate in the row -> that rate, unrounded, which is
           -- what a single staff-level number always produced. Several rates ->
           -- the blended average over the paid days, exactly what
           -- get_outstanding_payouts reports for the same worker.
           case when a.rate_variants <= 1 then a.one_rate
                when a.d > 0 then round(a.paid_rate_sum / a.d, 2)
                else a.one_rate end as eff_rate,
           -- THE GROSS. Any day row with no rate at all makes it NULL, as it
           -- always has (d * NULL): a rate nobody entered must read as
           -- "missing", never as money. Otherwise d * rate when the rate is
           -- uniform -- the old expression, byte for byte -- else the sum
           -- of the rates on the paid days.
           case when a.rateless_rows > 0 then null::numeric
                when a.rate_variants <= 1 then (a.d * a.one_rate)::numeric
                else a.paid_rate_sum::numeric end as eff_gross,
           row_number() over (partition by a.sid order by a.d desc, a.pl) rn
      from agg a),
  primary_row as (select r.sid, r.pl from ranked r where r.rn = 1),
  ln_src as (
    select l.id lid, l.staff_id lsid, l.llc_id lllc,
           least(l.installment_amount, l.balance_remaining) amt
    from staff_loan l
    where l.status='active'
      and l.balance_remaining > 0
      and (l.first_period_start is null or l.first_period_start <= s)
      and not exists (select 1 from staff_loan_installment i
                      where i.loan_id = l.id and i.period_start = s and i.period_end = e)
  ),
  ln_att as (
    select x.lsid,
           coalesce(m.pl, p.pl) as pl,
           x.amt,
           (x.lllc is null or m.pl is null) as unassigned
    from ln_src x
    left join ranked      m on m.sid = x.lsid and m.pl = x.lllc
    left join primary_row p on p.sid = x.lsid
  ),
  ln as (
    select a.lsid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned
    from ln_att a where a.pl is not null group by a.lsid, a.pl
  ),
  adj_src as (
    select a2.id aid, a2.staff_id asid, a2.llc_id allc, a2.amount amt,
           a2.adjustment_type atype, a2.description adesc, a2.service_date asvc,
           a2.period_start aps, a2.period_end ape, a2.days_count adays,
           a2.created_at acr
    from staff_payroll_adjustment a2
    where a2.period_start = s and a2.period_end = e and not a2.applied
  ),
  adj_att as (
    select x.aid, x.asid, x.allc, x.amt, x.atype, x.adesc, x.asvc,
           x.aps, x.ape, x.adays, x.acr,
           coalesce(m.pl, p.pl) as pl,
           (x.allc is null or m.pl is null) as unassigned
    from adj_src x
    left join ranked      m on m.sid = x.asid and m.pl = x.allc
    left join primary_row p on p.sid = x.asid
  ),
  adj as (
    select a.asid, a.pl, sum(a.amt) amt, bool_or(a.unassigned) unassigned,
           jsonb_agg(jsonb_build_object(
             'id',              a.aid,
             'description',     a.adesc,
             'amount',          a.amt,
             'adjustment_type', a.atype,
             'service_date',    a.asvc,
             'period_start',    a.aps,
             'period_end',      a.ape,
             'days_count',      a.adays,
             'supplemental',    false)
             order by a.asvc nulls last, a.acr) lines
    from adj_att a where a.pl is not null group by a.asid, a.pl
  ),
  -- OPEN DAYS. The same definition get_outstanding_payouts counts
  -- days_unsettled from: public.payout_unsettled_days. A scheduled day only
  -- becomes open once it has passed (a shift that has not started yet is not
  -- overdue); a timecard that exists and is neither approved nor paid is open
  -- from the moment it exists, whatever its date.
  open_src as (
    select u.staff_id osid, u.llc_id opl, u.facility_id ofid, u.service_date od
    from public.payout_unsettled_days(s, e) u
    where u.open_timecard or u.service_date < v_today
  ),
  open_agg as (
    select x.osid, x.opl,
           count(distinct (x.ofid, x.od))::int as n,
           array_agg(distinct x.od order by x.od) as dates
    from open_src x
    group by x.osid, x.opl
  ),
  -- ── UNCONFIRMED: scheduled, no time report AT ALL ────────────────────────
  -- The SAME predicate as `sched` above, plus the same staff/facility joins
  -- `base` makes — so this is exactly the set of day-rows the flag stops
  -- paying, including the duplicates a split shift produces, because those are
  -- paid twice today.
  unconf_src as (
    select sa.staff_id usid,
           coalesce(st4.payout_llc_override, f4.llc_id) as upl,
           f4.name uhome,
           sa.service_date ud
    from schedule_assignment sa
    join facility f4 on f4.id = sa.facility_id
    join staff st4 on st4.id = sa.staff_id
    where sa.service_date between s and e
      and not exists (select 1 from timecard t4
                      where t4.staff_id = sa.staff_id and t4.work_date = sa.service_date)
  ),
  -- The COUNT is over the raw rows (that is the money); the LINES are over the
  -- distinct (day, home) pairs, because naming the same shift twice in a
  -- tooltip helps nobody.
  unconf_day as (select distinct x.usid, x.upl, x.ud, x.uhome from unconf_src x),
  unconf as (
    select x.usid, x.upl, count(*)::int n from unconf_src x group by x.usid, x.upl
  ),
  unconf_l as (
    select d.usid, d.upl,
           jsonb_agg(jsonb_build_object('date', d.ud, 'home', d.uhome)
                     order by d.ud, d.uhome) lines
    from unconf_day d group by d.usid, d.upl
  ),
  -- ── UNAPPROVED: a time report EXISTS and is pending or rejected ──────────
  -- Driven off the timecard, not the schedule board: a report filed for a day
  -- nobody scheduled is stuck in exactly the same way and the board would not
  -- show it. Restricted to what WOULD have been a paid day had it been approved
  -- — regular, not time off — so the three counts read against each other
  -- honestly. 'paid' and 'approved' are deliberately NOT here.
  unappr_src as (
    select t5.id utid,
           t5.staff_id nsid,
           coalesce(st5.payout_llc_override, f5.llc_id) as npl,
           f5.name nhome,
           t5.work_date nd,
           t5.status nstat,
           t5.rejection_note nrej,
           -- The SAME answer the timesheets screen shows as "Not on the board"
           -- / "Scheduled at another home" (src/lib/timecardBoardGuard.js is
           -- its twin): the database approval guard's own function.
           public.timecard_board_match(t5.staff_id, t5.facility_id, t5.work_date) nboard
    from timecard t5
    join facility f5 on f5.id = t5.facility_id
    join staff st5 on st5.id = t5.staff_id
    where t5.work_date between s and e
      and t5.status in ('pending','rejected')
      and coalesce(t5.is_time_off,false) = false
      and coalesce(t5.pay_code,'regular') = 'regular'
  ),
  unappr as (
    select x.nsid, x.npl, count(*)::int n,
           -- Report-only fields (2026-11-04). None of them moves a count or an
           -- amount: every line here pays $0.00 either way.
           --   timecard_id     opens the card
           --   group           not_on_board | rejected | waiting
           --   reason          plain words for that group
           --   rejection_note  the reviewer's note on a rejected card
           jsonb_agg(jsonb_build_object(
             'date', x.nd, 'home', x.nhome, 'status', x.nstat,
             'timecard_id', x.utid,
             'board', x.nboard,
             'rejection_note', nullif(btrim(x.nrej), ''),
             'group', case when x.nboard in ('no_board','other_home') then 'not_on_board'
                           when x.nstat = 'rejected' then 'rejected'
                           else 'waiting' end,
             'reason', case when x.nboard = 'no_board' then 'Not on the board, cannot be approved'
                            when x.nboard = 'other_home' then 'Scheduled at another home, cannot be approved'
                            when x.nstat = 'rejected' then 'Rejected, needs the worker to resubmit or you to fix it'
                            else 'Waiting on approval' end)
                     order by x.nd, x.nhome) lines
    from unappr_src x group by x.nsid, x.npl
  ),
  -- ── The (worker, company) pairs with NOTHING to attach a count to ────────
  -- Every day of theirs is an unapproved report, so they are in neither branch
  -- of the union and have no row at all. Zero in every money column: this
  -- branch reports, it never pays, and it reads none of ranked's money CTEs.
  -- Unconfirmed pairs are included for completeness but cannot arise — a
  -- `sched` day always produces a ranked row, at weight 0 or 1.
  orphan as (
    select p.psid, p.ppl from (
      select u.usid psid, u.upl ppl from unconf u
      union select a.nsid, a.npl from unappr a
    ) p
    where p.ppl is not null
      and not exists (select 1 from ranked r2 where r2.sid = p.psid and r2.pl = p.ppl)
  ),
  supp_src as (
    select a3.id aid, a3.staff_id asid, a3.llc_id allc, a3.amount amt,
           a3.adjustment_type atype, a3.description adesc, a3.service_date asvc,
           a3.period_start aps, a3.period_end ape, a3.days_count adays,
           a3.created_at acr
    from staff_payroll_adjustment a3
    where not a3.applied
      and a3.period_start <= e
      and (a3.period_start < s
           or a3.period_end <> e
           or not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id))
  ),
  supp as (
    select x.asid, x.allc,
           sum(x.amt) amt,
           min(x.aps) ps, max(x.ape) pe,
           count(distinct (x.aps, x.ape))::int nper,
           jsonb_agg(jsonb_build_object(
             'id',              x.aid,
             'description',     x.adesc,
             'amount',          x.amt,
             'adjustment_type', x.atype,
             'service_date',    x.asvc,
             'period_start',    x.aps,
             'period_end',      x.ape,
             'days_count',      x.adays,
             'supplemental',    true)
             order by x.aps, x.asvc nulls last, x.acr) lines
    from supp_src x
    group by x.asid, x.allc
  )

  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.eff_rate, r.eff_gross,
         coalesce(ln.amt, 0),
         coalesce(adj.amt, 0),
         r.eff_gross - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),
         r.pm, (r.rateless_rows > 0), r.src,
         (coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false)),
         coalesce(og.n, 0),
         og.dates,
         false,
         null::text,
         coalesce(adj.lines, '[]'::jsonb),
         r.ad,
         coalesce(uc.n, 0),
         coalesce(ucl.lines, '[]'::jsonb),
         coalesce(un.n, 0),
         coalesce(un.lines, '[]'::jsonb),
         v_require
  from ranked r
  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl
  left join adj on adj.asid = r.sid and adj.pl = r.pl
  left join open_agg og on og.osid = r.sid and og.opl = r.pl
  left join unconf   uc  on uc.usid  = r.sid and uc.upl  = r.pl
  left join unconf_l ucl on ucl.usid = r.sid and ucl.upl = r.pl
  left join unappr   un  on un.nsid  = r.sid and un.npl  = r.pl

  union all

  -- The report-only row: a worker whose whole period is unapproved reports.
  -- ZERO in every money column, which is what makes it safe — it cannot move a
  -- subtotal, and it touches none of ranked, primary_row, ln, adj or supp, so
  -- it cannot move an attachment either. It exists so that "this person is
  -- being paid nothing" is something the screen SAYS rather than something the
  -- reader has to notice.
  select o.psid,
         st6.first_name || ' ' || st6.last_name,
         nullif(array_to_string(st6.aka_names, ', '), ''),
         o.ppl,
         null::text,
         0::bigint,
         null::numeric,
         0::numeric,
         0::numeric,
         0::numeric,
         0::numeric,
         st6.payment_method,
         false,
         null::text,
         false,
         0,
         null::date[],
         false,
         null::text,
         '[]'::jsonb,
         0::bigint,
         coalesce(uc2.n, 0),
         coalesce(ucl2.lines, '[]'::jsonb),
         coalesce(un2.n, 0),
         coalesce(un2.lines, '[]'::jsonb),
         v_require
  from orphan o
  join staff st6 on st6.id = o.psid
  left join unconf   uc2  on uc2.usid  = o.psid and uc2.upl  = o.ppl
  left join unconf_l ucl2 on ucl2.usid = o.psid and ucl2.upl = o.ppl
  left join unappr   un2  on un2.nsid  = o.psid and un2.npl  = o.ppl

  union all

  select x.asid,
         st3.first_name || ' ' || st3.last_name,
         nullif(array_to_string(st3.aka_names, ', '), ''),
         x.allc,
         null::text,
         0::bigint,
         null::numeric,
         0::numeric,
         0::numeric,
         x.amt,
         x.amt,
         st3.payment_method,
         false,
         null::text,
         false,
         0,
         null::date[],
         true,
         case when x.nper = 1
           then 'Unapplied from the ' || to_char(x.ps, 'MM/DD') || '-' || to_char(x.pe, 'MM/DD/YYYY')
                || ' pay period. Not carried by this run - pay it as its own transaction.'
           else 'Unapplied from ' || x.nper || ' earlier pay periods, ' || to_char(x.ps, 'MM/DD/YYYY')
                || ' onward. Not carried by this run - pay it as its own transaction.'
         end,
         x.lines,
         0::bigint,
         0,
         '[]'::jsonb,
         0,
         '[]'::jsonb,
         v_require
  from supp x
  join staff st3 on st3.id = x.asid

  order by 2, 4, 18;
end $function$;


-- ── 4. Payout-prep warnings (report only) ───────────────────────────────────
-- The window every payout-prep warning covers: from the earliest pay period
-- that has not reached its pay day yet (or the current period, if earlier)
-- through the end of the NEXT period. On 2026-11-04 that is 10/17 (pays
-- 11/06) .. 11/27.
CREATE OR REPLACE FUNCTION public.payout_prep_window(OUT window_start date, OUT window_end date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH t AS (SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date AS d),
  cur AS (
    SELECT pp.period_start, pp.period_end FROM pay_period pp, t
     WHERE t.d BETWEEN pp.period_start AND pp.period_end
     ORDER BY pp.period_start LIMIT 1),
  unpaid AS (SELECT min(pp.period_start) AS s FROM pay_period pp, t WHERE pp.pay_date >= t.d),
  nxt AS (
    SELECT pp.period_end FROM pay_period pp, cur
     WHERE pp.period_start > cur.period_end
     ORDER BY pp.period_start LIMIT 1)
  SELECT least((SELECT period_start FROM cur), (SELECT s FROM unpaid)),
         coalesce((SELECT period_end FROM nxt), (SELECT period_end FROM cur));
$function$;

-- Every (person, home) with a timecard (pending / approved / paid, regular,
-- not time off) or a scheduled day in the window, where the one rate
-- definition resolves to nothing. Payroll tier only; anyone else gets zero rows.
CREATE OR REPLACE FUNCTION public.get_missing_pay_rates(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(staff_id uuid, worker text, facility_id uuid, home text, days integer, timecard_days integer, scheduled_days integer, first_date date, last_date date, message text, window_start date, window_end date)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare s date; e date;
begin
  if not (select public.can_run_payout()) then
    return;
  end if;
  select coalesce(p_from, w.window_start), coalesce(p_to, w.window_end)
    into s, e from public.payout_prep_window() w;
  return query
  with d as (
    select t.staff_id as sid, t.facility_id as fid, t.work_date as wd, 'timecard'::text as src
      from timecard t
     where t.work_date between s and e
       and t.status in ('pending','approved','paid')
       and coalesce(t.is_time_off, false) = false
       and coalesce(t.pay_code, 'regular') = 'regular'
    union
    -- Every board row, as get_period_payout_preview counts them.
    select sa.staff_id, sa.facility_id, sa.service_date, 'schedule'::text
      from schedule_assignment sa
     where sa.service_date between s and e
       and sa.staff_id is not null
  ),
  g as (
    select d.sid, d.fid,
           count(distinct d.wd)::int as n,
           (count(distinct d.wd) filter (where d.src = 'timecard'))::int as ntc,
           (count(distinct d.wd) filter (where d.src = 'schedule'))::int as nsch,
           min(d.wd) as d1, max(d.wd) as d2
      from d
     group by d.sid, d.fid
  )
  select g.sid,
         btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, '')),
         g.fid, f.name, g.n, g.ntc, g.nsch, g.d1, g.d2,
         btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, ''))
           || ' has no pay rate at ' || f.name,
         s, e
    from g
    join staff st on st.id = g.sid
    join facility f on f.id = g.fid
    left join public.payout_rate_at_home() r on r.staff_id = g.sid and r.facility_id = g.fid
   where r.pay_rate is null
   order by 2, 4;
end $function$;

-- Two timecards of the same person at DIFFERENT homes whose clock ranges
-- overlap. Statuses approved / pending / paid, not time off. A card touches
-- the window when its work_date is in it. Report only: nothing is changed.
CREATE OR REPLACE FUNCTION public.get_timecard_overlaps(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(staff_id uuid, worker text, timecard_id uuid, work_date date, home text, status text, clock_in timestamp with time zone, clock_out timestamp with time zone, other_timecard_id uuid, other_work_date date, other_home text, other_status text, other_clock_in timestamp with time zone, other_clock_out timestamp with time zone, overlap_minutes integer, message text, window_start date, window_end date)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare s date; e date;
begin
  if not (select public.can_run_payout()) then
    return;
  end if;
  select coalesce(p_from, w.window_start), coalesce(p_to, w.window_end)
    into s, e from public.payout_prep_window() w;
  return query
  with c as (
    select t.id, t.staff_id as sid, t.facility_id as fid, t.work_date as wd, t.status as st,
           t.clock_in as ci, t.clock_out as co, f.name as fname
      from timecard t
      join facility f on f.id = t.facility_id
     where t.status in ('approved','pending','paid')
       and coalesce(t.is_time_off, false) = false
       and t.clock_in is not null and t.clock_out is not null
       and t.clock_out > t.clock_in
       and t.work_date between s - 2 and e + 2
  ),
  p as (
    select a.*, b.id as bid, b.fid as bfid, b.wd as bwd, b.st as bst, b.ci as bci, b.co as bco,
           b.fname as bfname
      from c a
      join c b on b.sid = a.sid
              and b.fid <> a.fid
              and (a.ci, a.id) < (b.ci, b.id)
              and a.ci < b.co and b.ci < a.co
     where a.wd between s and e or b.wd between s and e
  ),
  fmt as (
    select p.*,
           btrim(coalesce(stf.first_name, '') || ' ' || coalesce(stf.last_name, '')) as wname,
           (extract(epoch from (least(p.co, p.bco) - greatest(p.ci, p.bci))) / 60)::int as mins
      from p join staff stf on stf.id = p.sid
  )
  select x.sid, x.wname, x.id, x.wd, x.fname, x.st, x.ci, x.co,
         x.bid, x.bwd, x.bfname, x.bst, x.bci, x.bco, x.mins,
         x.wname || ' has overlapping timecards at two homes: '
           || x.fname || ' (' || x.st || ', '
           || to_char(x.ci at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ' to '
           || to_char(x.co at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ') and '
           || x.bfname || ' (' || x.bst || ', '
           || to_char(x.bci at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ' to '
           || to_char(x.bco at time zone 'America/Los_Angeles', 'FMMM/FMDD FMHH12:MI AM') || ').',
         s, e
    from fmt x
   order by x.wname, x.ci;
end $function$;

REVOKE ALL ON FUNCTION public.payout_prep_window() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_missing_pay_rates(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_timecard_overlaps(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payout_prep_window() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_missing_pay_rates(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_timecard_overlaps(date, date) TO authenticated, service_role;

-- ── 5. Data: defaults for active caregivers, home rows -> "uses default" ────
DO $data$
declare
  v_conf text; v_bad text; v_before int; v_after int;
  n_rate int; n_type int; n_rows int; n_gained int;
begin
  -- Every (worker, home) as it resolves BEFORE the data change, through the
  -- definition every payout path reads.
  create temp table _dpr_before on commit drop as
    select r.staff_id, r.facility_id, r.pay_rate, t.pay_rate_type
      from public.payout_rate_at_home() r
      join public.payout_rate_type_at_home() t
        on t.staff_id = r.staff_id and t.facility_id = r.facility_id;
  select count(*) into v_before from _dpr_before;
  if v_before = 0 then
    raise exception 'default pay rate migration: the rate helper returned no rows (not running as postgres?) - nothing applied';
  end if;

  create temp table _dpr_cg on commit drop as
    select s.id as staff_id, s.first_name || ' ' || s.last_name as worker,
           s.pay_rate as s_rate, s.pay_rate_type as s_type,
           array_agg(distinct sra.pay_rate) filter (where sra.pay_rate is not null) as rates,
           array_agg(distinct sra.pay_rate_type) filter (where sra.pay_rate_type is not null) as types
      from staff s
      join staff_role_assignment sra
        on sra.staff_id = s.id and sra.status = 'active'
       and sra.staff_role = 'caregiver' and sra.facility_id is not null
     where s.status = 'active'
     group by s.id, s.first_name, s.last_name, s.pay_rate, s.pay_rate_type;

  select string_agg(format('%s (%s): default %s/%s, home rates %s, types %s',
                           worker, staff_id, coalesce(s_rate::text, 'blank'), coalesce(s_type, 'blank'),
                           coalesce(rates::text, '{}'), coalesce(types::text, '{}')), '; ' order by worker)
    into v_conf
    from _dpr_cg
   where coalesce(cardinality(rates), 0) > 1
      or coalesce(cardinality(types), 0) > 1
      or (s_rate is not null and rates is not null and s_rate <> rates[1])
      or (s_type is not null and types is not null and s_type <> types[1]);
  if v_conf is not null then
    raise exception 'default pay rate migration STOPPED - nothing applied. Conflicting rates: %', v_conf;
  end if;

  -- a. Fill a blank default (rate and/or basis) from the identical home rows.
  update staff s
     set pay_rate      = coalesce(s.pay_rate, c.rates[1]),
         pay_rate_type = coalesce(s.pay_rate_type, case when coalesce(s.pay_rate, c.rates[1]) is not null then c.types[1] end)
    from _dpr_cg c
   where c.staff_id = s.id
     and ((s.pay_rate is null and c.rates is not null)
          or (s.pay_rate_type is null and c.types is not null and coalesce(s.pay_rate, c.rates[1]) is not null));
  select count(*) filter (where s_rate is null and rates is not null),
         count(*) filter (where s_type is null and types is not null and coalesce(s_rate, rates[1]) is not null)
    into n_rate, n_type from _dpr_cg;

  -- b. A caregiver home row equal to the default now "uses the default".
  update staff_role_assignment sra
     set pay_rate = null, pay_rate_type = null
    from staff s
   where s.id = sra.staff_id
     and s.status = 'active'
     and sra.status = 'active'
     and sra.staff_role = 'caregiver'
     and sra.pay_rate is not null
     and sra.pay_rate = s.pay_rate
     and (sra.pay_rate_type is null or sra.pay_rate_type = s.pay_rate_type)
     and not exists (
       select 1 from staff_role_assignment o
        where o.staff_id = sra.staff_id and o.facility_id = sra.facility_id
          and o.status = 'active' and o.id <> sra.id and o.pay_rate is not null
          and (o.staff_role <> 'caregiver' or o.pay_rate <> s.pay_rate));
  get diagnostics n_rows = row_count;

  -- d. Nothing that resolved before may resolve differently now. A NULL basis
  -- and 'daily' are the same thing to every payout path (coalesce(.., 'daily')).
  create temp table _dpr_after on commit drop as
    select r.staff_id, r.facility_id, r.pay_rate, t.pay_rate_type
      from public.payout_rate_at_home() r
      join public.payout_rate_type_at_home() t
        on t.staff_id = r.staff_id and t.facility_id = r.facility_id;
  select count(*) into v_after from _dpr_after;
  select string_agg(format('%s @ %s: %s/%s -> %s/%s', b.staff_id, b.facility_id,
                           b.pay_rate, coalesce(b.pay_rate_type, 'blank'),
                           a.pay_rate, coalesce(a.pay_rate_type, 'blank')), '; ')
    into v_bad
    from _dpr_before b
    left join _dpr_after a on a.staff_id = b.staff_id and a.facility_id = b.facility_id
   where b.pay_rate is not null
     and (a.pay_rate is distinct from b.pay_rate
          or coalesce(a.pay_rate_type, 'daily') <> coalesce(b.pay_rate_type, 'daily'));
  -- ...and against the OLD rule (section 0), so a change in the helpers is caught too.
  if v_bad is null then
    select string_agg(format('%s @ %s: %s/%s -> %s/%s (old rule)', o.staff_id, o.facility_id,
                             o.pay_rate, coalesce(o.pay_rate_type, 'blank'),
                             a.pay_rate, coalesce(a.pay_rate_type, 'blank')), '; ')
      into v_bad
      from _dpr_old o
      left join _dpr_after a on a.staff_id = o.staff_id and a.facility_id = o.facility_id
     where o.pay_rate is not null
       and (a.pay_rate is distinct from o.pay_rate
            or coalesce(a.pay_rate_type, 'daily') <> coalesce(o.pay_rate_type, 'daily'));
  end if;
  if v_bad is not null or v_after <> v_before then
    raise exception 'default pay rate migration STOPPED - nothing applied. A resolved rate would change (% before, % after): %',
      v_before, v_after, coalesce(v_bad, 'row count changed');
  end if;
  select count(*) into n_gained
    from _dpr_before b join _dpr_after a on a.staff_id = b.staff_id and a.facility_id = b.facility_id
   where b.pay_rate is null and a.pay_rate is not null;

  raise notice 'default pay rate migration: % defaults set, % default bases filled, % home rows now use the default, % (worker, home) pairs gained a rate, 0 resolved rates changed',
    n_rate, n_type, n_rows, n_gained;
end $data$;
