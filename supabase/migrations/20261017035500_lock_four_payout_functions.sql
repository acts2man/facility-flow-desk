-- Fix C: lock down four payout / pay-data functions.
--
-- Decision (Troy, 2026-10-17):
--   * get_staff_1099_totals, check_orphaned_timesheet_links and
--     payout_rate_type_at_home are payroll tier only: public.can_run_payout()
--     (app_manager, executive_director, office_manager), the same check #905 /
--     #906 / #909 / 20261012133157 used.
--   * create_extra_days_payout ("Extra Days") stays open to the roles that use
--     it today: the payroll tier at any home, plus home_director and
--     compliance_manager ("Team Lead"), who may only enter Extra Days for a
--     staff member at a home on their own user_facility_access list.
--     approved_by is now taken from the signed-in user; p_created_by is kept
--     in the signature (existing callers send it) and ignored.
--
-- Before (read from live 2026-10-17):
--   function                          kind              EXECUTE
--   get_staff_1099_totals(uuid)       sql, DEFINER      PUBLIC, anon, authenticated, service_role
--   create_extra_days_payout(...)     plpgsql, DEFINER  authenticated, service_role
--   check_orphaned_timesheet_links()  plpgsql, DEFINER  authenticated, service_role
--   payout_rate_type_at_home()        sql, invoker      anon, authenticated, service_role
-- None had a role check. With no login, get_staff_1099_totals returned any
-- worker's 1099 totals; any signed-in login could create an Extra Days payout
-- for any worker at any LLC and write any approved_by text.
--
-- After:
--   function                          outside the tier                     EXECUTE
--   get_staff_1099_totals             0 rows                               authenticated, service_role
--   create_extra_days_payout          42501 (role, or home not theirs)     unchanged
--   check_orphaned_timesheet_links    42501 (cron + service_role pass)     unchanged
--   payout_rate_type_at_home          0 rows                               authenticated, service_role
--
-- payout_rate_type_at_home keeps the authenticated grant on purpose: its one
-- caller, generate_disbursement_batch, is SECURITY INVOKER and runs with the
-- payroll user's own rights (it raises 42501 itself unless can_run_payout()).
--
-- Home check (create_extra_days_payout). The database had no function for
-- "is this home on this user's list". The two existing definitions both read
-- user_facility_access by email: src/lib/useAdjustmentScope.js (the client
-- rule the Adjustment dialog already enforces) and get_impersonation_context.
-- The check below uses that same definition (user_facility_access.user_email =
-- the caller's user_profile.email). A staff member is "at" a home when they
-- have an active staff_role_assignment, a schedule_assignment or a timecard
-- there, and the home must belong to p_llc_id, the LLC that will pay.
--
-- Scheduled caller: check-orphaned-timesheet-links (cron jobid 20) runs
-- `select public.check_orphaned_timesheet_links();` as postgres with no JWT.
-- The guard lets it through exactly as check_ach_enrollment_gaps does:
-- auth.uid() is null AND the 'role' setting is service_role, or 'none' with
-- session_user postgres. A signed-in call with no user does not get through.
--
-- Signatures, return types, volatility, SECURITY DEFINER/INVOKER and
-- search_path are unchanged. Rollback: supabase/tests/lock_four_functions/
-- rollback.sql (the live definitions and grants from before this file).

-- ── get_staff_1099_totals ──
CREATE OR REPLACE FUNCTION public.get_staff_1099_totals(p_staff_id uuid)
 RETURNS TABLE(tax_year integer, llc_id text, llc_name text, total numeric, payment_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT date_part('year', cp.pay_date)::int, cp.llc_id, COALESCE(l.name, cp.llc_id),
         SUM(cp.net_amount), COUNT(*)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided' AND cp.taxable_1099 = true
    -- Payroll tier only; anyone else, and a call with no signed-in user, gets
    -- zero rows.
    AND (SELECT public.can_run_payout())
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) FROM PUBLIC, anon;

-- ── create_extra_days_payout ──
CREATE OR REPLACE FUNCTION public.create_extra_days_payout(p_staff_id uuid, p_llc_id text, p_days numeric, p_note text, p_period_start date, p_period_end date, p_created_by text DEFAULT NULL::text, p_service_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rate numeric; v_fac uuid; v_name text; v_amount numeric;
  v_adj_id uuid; v_batch_exists boolean; v_next_end date;
  v_actor text;
begin
  -- Payroll tier: any home. home_director / compliance_manager (primary role,
  -- active login): only a staff member at a home on their own
  -- user_facility_access list, within the paying LLC. Everyone else, and a
  -- call with no signed-in user, is refused.
  if not (select public.can_run_payout()) then
    if not exists (
      select 1
        from user_profile up
        join functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.id = auth.uid()
         and up.is_active
         and public.normalize_role(fa.assigned_role) in ('home_director', 'compliance_manager')
    ) then
      raise exception 'Not authorized to record an Extra Days payout' using errcode = '42501';
    end if;
    if not exists (
      select 1
        from user_profile up
        join user_facility_access ufa on ufa.user_email = up.email
        join facility f on f.id = ufa.facility_id and f.llc_id = p_llc_id
       where up.id = auth.uid()
         and (exists (select 1 from staff_role_assignment sra
                       where sra.staff_id = p_staff_id and sra.facility_id = f.id
                         and sra.status = 'active')
              or exists (select 1 from schedule_assignment sa
                          where sa.staff_id = p_staff_id and sa.facility_id = f.id)
              or exists (select 1 from timecard tc
                          where tc.staff_id = p_staff_id and tc.facility_id = f.id))
    ) then
      raise exception 'You can only record Extra Days for staff at your own homes' using errcode = '42501';
    end if;
  end if;

  -- approved_by is the signed-in user, never the caller's text.
  select coalesce(nullif(concat_ws(' ', nullif(btrim(up.first_name), ''), nullif(btrim(up.last_name), '')), ''),
                  up.email)
    into v_actor
    from user_profile up where up.id = auth.uid();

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

  select coalesce(sra.pay_rate, s.pay_rate), f.id into v_rate, v_fac
    from staff s
    join schedule_assignment sa on sa.staff_id = s.id
    join facility f on f.id = sa.facility_id and f.llc_id = p_llc_id
    left join staff_role_assignment sra
           on sra.staff_id = s.id and sra.facility_id = f.id and sra.status = 'active'
   where s.id = p_staff_id order by sa.service_date desc limit 1;

  if v_rate is null then
    select coalesce(sra.pay_rate, s.pay_rate), sra.facility_id into v_rate, v_fac
      from staff s
      left join staff_role_assignment sra on sra.staff_id = s.id and sra.status = 'active'
      left join facility f on f.id = sra.facility_id and f.llc_id = p_llc_id
     where s.id = p_staff_id and f.id is not null limit 1;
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
     p_period_start, p_period_end, false, v_actor, p_service_date)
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

-- ── check_orphaned_timesheet_links ──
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
  -- postgres, no SET ROLE, no JWT) and a service-role call. Inside SECURITY
  -- DEFINER current_user is always the owner, so the caller is read from the
  -- 'role' setting, which SET ROLE sets and a definer call leaves alone. This
  -- writes system_alert, so anyone else is refused.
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
           tl.used_at, coalesce(s.pay_rate,0) as rate
    from timesheet_link tl
    join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    join staff s on s.id = tl.staff_id
    join facility f on f.id = sa.facility_id
    join llc l on l.llc_id = coalesce(s.payout_llc_override, f.llc_id)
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

-- ── payout_rate_type_at_home ──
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
 -- zero rows. generate_disbursement_batch (invoker) calls this as the payroll
 -- user, so it still sees every row.
 WHERE (SELECT public.can_run_payout());
$function$;

REVOKE EXECUTE ON FUNCTION public.payout_rate_type_at_home() FROM PUBLIC, anon;
