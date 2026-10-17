-- ROLLBACK REFERENCE - NOT A MIGRATION. Nothing runs this file automatically.
--
-- The live definitions of the four functions migration
-- 20261017042345_lock_extra_days_1099_and_rate_type_functions.sql replaces, captured
-- from production (ntkmjjfjlipdqxkykrtw) with pg_get_functiondef() on
-- 2026-10-17 ~04:10 UTC, before that migration. Byte for byte what live
-- returned; the md5 on each header is md5(pg_get_functiondef(oid)) from live.
--
-- HOW TO ROLL BACK (only by a new migration merged to main, CLAUDE.md §0A):
-- copy these four blocks into a new migration, then add the two grants at the
-- bottom. CREATE OR REPLACE keeps each function's current grants.
--
-- Live ACLs before:
--   get_staff_1099_totals          {=X,postgres=X,anon=X,authenticated=X,service_role=X}
--   create_extra_days_payout       {postgres=X,authenticated=X,service_role=X}
--   check_orphaned_timesheet_links {postgres=X,authenticated=X,service_role=X}
--   payout_rate_type_at_home       {postgres=X,anon=X,authenticated=X,service_role=X}

-- ── get_staff_1099_totals  md5 d348c552f151bcd4ea92d75c4d45c8d4 ──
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
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$function$;

-- ── create_extra_days_payout  md5 c6e37e59a664e8ed8b26ca3b75819a5b ──
CREATE OR REPLACE FUNCTION public.create_extra_days_payout(p_staff_id uuid, p_llc_id text, p_days numeric, p_note text, p_period_start date, p_period_end date, p_created_by text DEFAULT NULL::text, p_service_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rate numeric; v_fac uuid; v_name text; v_amount numeric;
  v_adj_id uuid; v_batch_exists boolean; v_next_end date;
begin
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
     p_period_start, p_period_end, false, p_created_by, p_service_date)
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

-- ── check_orphaned_timesheet_links  md5 38496fde78875d0c5315b30f09a0dc8c ──
CREATE OR REPLACE FUNCTION public.check_orphaned_timesheet_links()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_n int := 0;
begin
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

-- ── payout_rate_type_at_home  md5 d0a76a95380fde45b7123a84a26cc630 ──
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
  LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id;
$function$;

GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon;
