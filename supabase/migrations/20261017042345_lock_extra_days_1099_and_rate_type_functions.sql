-- Lock down four functions any signed-in user (two of them: anyone with the
-- public anon key) could call: get_staff_1099_totals, create_extra_days_payout,
-- check_orphaned_timesheet_links, payout_rate_type_at_home.
--
-- Before (read from live 2026-10-17, ntkmjjfjlipdqxkykrtw): none had a role
-- check. get_staff_1099_totals (SECURITY DEFINER) returned any worker's 1099
-- totals to PUBLIC/anon. create_extra_days_payout (SECURITY DEFINER) let any
-- login create a money adjustment and stamped approved_by from the caller's own
-- p_created_by. check_orphaned_timesheet_links let any login write
-- system_alert rows that quote a pay rate. payout_rate_type_at_home was
-- executable by anon.
--
-- After: each function is its live text (supabase/tests/lock_four_functions/
-- 00_live_*.sql, md5-checked by src/lib/__tests__/lockFourFunctions.test.js)
-- with only the edits in supabase/tests/lock_four_functions/edits.json:
--
--   function                         outside the rule
--   get_staff_1099_totals            0 rows (can_run_payout() in WHERE)
--   create_extra_days_payout         42501 (see the rule in the function)
--   check_orphaned_timesheet_links   42501, except the cron and service-role
--   payout_rate_type_at_home         0 rows (can_run_payout() in WHERE)
--
-- create_extra_days_payout (decision, Troy 2026-10-17): the payroll tier
-- (can_run_payout) at any home; home_director and compliance_manager only for
-- a caregiver with a shift, an active role row or a timecard at one of their
-- own user_facility_access homes in p_llc_id. approved_by now comes from the
-- signed-in user; p_created_by is accepted and ignored. Signature unchanged,
-- so PayrollAdjustmentDialog keeps working as is.
--
-- Then REVOKE EXECUTE from PUBLIC and anon on all four. authenticated,
-- service_role and postgres keep EXECUTE: generate_disbursement_batch (an
-- invoker function) calls payout_rate_type_at_home with the payroll user's own
-- rights, and the payroll tier still runs check_orphaned_timesheet_links.
-- Signatures, return types, volatility, SECURITY DEFINER/INVOKER and
-- search_path are unchanged. No table is changed.
--
-- Callers (checked 2026-10-17):
--   * get_staff_1099_totals: src/pages/StaffDetail.jsx taxable chips, query
--     enabled only for canAccessPayroll (the same three roles).
--   * create_extra_days_payout: src/lib/payrollAdjustments.js
--     createExtraDaysPayout <- PayrollAdjustmentDialog on /timesheets and
--     /timecard-approval (canCreatePayrollAdjustment + useAdjustmentScope).
--   * check_orphaned_timesheet_links: cron 'check-orphaned-timesheet-links'
--     (35 15 * * *, as postgres). No client call.
--   * payout_rate_type_at_home: generate_disbursement_batch only.
--
-- ─── ROLLBACK ──────────────────────────────────────────────────────────────
-- Only by a new migration merged to main (CLAUDE.md §0A). Copy the four
-- CREATE OR REPLACE blocks from supabase/rollback/20261017042345_lock_four_functions_before.sql
-- (the live definitions from before this migration, byte for byte), then:
--
-- GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon;
-- (create_extra_days_payout and check_orphaned_timesheet_links had no PUBLIC
-- or anon grant before.)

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
  -- Payroll tier only; anyone else, and a call with no signed-in user, gets
  -- zero rows.
  WHERE (SELECT public.can_run_payout())
    AND cp.staff_id = p_staff_id AND cp.status <> 'voided' AND cp.taxable_1099 = true
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$function$;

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
 -- zero rows. Its one SQL caller, generate_disbursement_batch, already
 -- refuses anyone outside the tier.
 WHERE (SELECT public.can_run_payout());
$function$;

REVOKE EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.create_extra_days_payout(uuid, text, numeric, text, date, date, text, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_orphaned_timesheet_links() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.payout_rate_type_at_home() FROM PUBLIC, anon;

NOTIFY pgrst, 'reload schema';
