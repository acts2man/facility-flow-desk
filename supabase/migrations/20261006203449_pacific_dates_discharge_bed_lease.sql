-- Pacific calendar dates in four discharge / bed-lease functions (CLAUDE.md §3.10).
--
-- Each function below is the LIVE definition (pg_get_functiondef, read
-- 2026-10-06), copied verbatim. The ONLY change is the UTC calendar date
-- `current_date` / `CURRENT_DATE` → `(now() at time zone 'America/Los_Angeles')::date`
-- at these six spots (line numbers are in pg_get_functiondef output, line 1 =
-- CREATE OR REPLACE FUNCTION):
--
--   discharge_resident                        line 39  invoice date passed to generate_discharge_final_invoice
--   roll_forward_bed_lease_obligations        line 6   v_cur (current month)
--   sweep_bed_lease_payout_alerts             line 8   v_cur (current month)
--   sweep_bed_lease_payout_alerts             line 88  due_date of the "Stop bed-lease payouts" task
--   trg_move_history_stop_bed_lease_payouts   line 34  due_date of the ACTION NEEDED task
--   trg_move_history_stop_bed_lease_payouts   line 53  due_date of the "payouts stopped" task
--
-- Why: Postgres runs in UTC, so current_date is "tomorrow" in Sacramento from
-- ~4/5pm PT to midnight. A discharge recorded in that window stamped tomorrow's
-- date on the final invoice; a manual sweep/roll-forward run late on the last
-- day of a month treated the NEXT month as current.
--
-- CREATE OR REPLACE keeps each function's owner and grants. Signatures, defaults,
-- SECURITY DEFINER and search_path settings are reproduced exactly as live.
-- The repo's older copies of discharge_resident (20260731120000) and the
-- bed-lease functions (20260911080003) do NOT match live; live is the base here.
-- generate_discharge_final_invoice and ~20 other functions also use
-- current_date; they are out of scope for this PR.

-- ── discharge_resident (line 39) ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.discharge_resident(p_resident_id uuid, p_discharge_date date, p_discharge_type text DEFAULT 'discharged'::text, p_bill_through date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  res resident%rowtype; prof billing_profile%rowtype; v_al payer_alias%rowtype;
  v_bill_through date; v_status text; v_last_billed date; v_period_start date;
  v_month date; v_slice_start date; v_slice_end date; v_inv jsonb;
  v_invoices jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb;
  v_profiles_off int := 0; v_assign_closed int := 0; v_beds_freed int := 0;
  v_holds_closed int := 0; v_alerts_resolved int := 0; v_hold_end timestamptz;
begin
  if p_resident_id is null or p_discharge_date is null then
    return jsonb_build_object('success',false,'reason','resident_id and discharge_date required'); end if;
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('success',false,'reason','resident not found'); end if;
  v_bill_through := coalesce(p_bill_through, p_discharge_date);
  v_status := case when lower(coalesce(p_discharge_type,'')) like '%deceas%' then 'deceased' else 'discharged' end;

  for prof in select * from billing_profile where resident_id = p_resident_id and status='active' loop
    select * into v_al from payer_alias where id = prof.payer_alias_id;
    if coalesce(prof.rate_amount,0) <= 0 then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','zero-rate (Charity/Subsidy)');
    elsif coalesce(v_al.manual_only,false) then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','manual_only payer');
    elsif coalesce(v_al.billing_type,'')='calendar_based' or coalesce(v_al.prepaid,false) then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','calendar_based/prepaid — billed in advance');
    else
      select max(period_end) into v_last_billed from accounting_invoice
        where billing_profile_id=prof.id and status<>'void' and period_end is not null;
      v_period_start := coalesce(v_last_billed + 1, prof.start_date);
      if prof.start_date is not null and v_period_start < prof.start_date then v_period_start := prof.start_date; end if;
      if v_period_start is not null and v_period_start <= v_bill_through then
        v_month := date_trunc('month',v_period_start)::date;
        while v_month <= v_bill_through loop
          v_slice_start := greatest(v_period_start, v_month);
          v_slice_end   := least(v_bill_through, (v_month + interval '1 month - 1 day')::date);
          if v_slice_start <= v_slice_end then
            v_inv := generate_discharge_final_invoice(prof.id, v_slice_start, v_slice_end, p_discharge_type, (now() at time zone 'America/Los_Angeles')::date, p_discharge_date);
            v_invoices := v_invoices || jsonb_build_object('payer',prof.payer_name,'result',v_inv);
          end if;
          v_month := (v_month + interval '1 month')::date;
        end loop;
      else
        v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','nothing unbilled through bill_through');
      end if;
    end if;
  end loop;

  update bed set status='vacant', updated_at=now()
   where id in (select bed_id from assignment where resident_id=p_resident_id and status='active');
  get diagnostics v_beds_freed = row_count;
  update assignment set end_date=p_discharge_date, status='completed', updated_at=now()
   where resident_id=p_resident_id and status='active';
  get diagnostics v_assign_closed = row_count;
  update billing_profile set billing_active=false, status='inactive', end_date=p_discharge_date
   where resident_id=p_resident_id and status='active';
  get diagnostics v_profiles_off = row_count;
  update resident set status=v_status,
                      discharge_date=p_discharge_date,
                      discharge_type=p_discharge_type,
                      discharge_reason=p_reason
   where id=p_resident_id;

  -- ADDED: close any open hold. Last covered day = discharge date, end of day Pacific.
  v_hold_end := ((p_discharge_date + 1)::timestamp at time zone 'America/Los_Angeles') - interval '1 second';
  update resident_hold_event h
     set status     = 'closed',
         hold_end   = greatest(v_hold_end, h.hold_start),
         return_notes = concat_ws(' | ', nullif(h.return_notes,''),
                        'Auto-closed by discharge ('||v_status||') effective '||to_char(p_discharge_date,'YYYY-MM-DD')),
         updated_at = now()
   where h.resident_id = p_resident_id
     and h.status = 'active';
  get diagnostics v_holds_closed = row_count;

  -- ADDED: resolve any open alerts for this resident.
  update system_alert
     set resolved_at    = now(),
         resolved_by    = 'auto_discharge',
         resolved_notes = 'Auto-resolved: resident '||v_status||' effective '||to_char(p_discharge_date,'YYYY-MM-DD'),
         updated_at     = now()
   where resident_id = p_resident_id
     and resolved_at is null;
  get diagnostics v_alerts_resolved = row_count;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,
    'discharge_date',to_char(p_discharge_date,'YYYY-MM-DD'),'bill_through',to_char(v_bill_through,'YYYY-MM-DD'),
    'status_set',v_status,'reason',p_reason,'assignments_closed',v_assign_closed,
    'beds_freed',v_beds_freed,'profiles_deactivated',v_profiles_off,
    'holds_closed',v_holds_closed,'alerts_resolved',v_alerts_resolved,
    'invoices',v_invoices,'skipped',v_skipped);
end; $function$;

-- ── roll_forward_bed_lease_obligations (line 6) ─────────────────────────────
CREATE OR REPLACE FUNCTION public.roll_forward_bed_lease_obligations()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE v_created int:=0; v_n int; v_m date; v_cur date := date_trunc('month',(now() at time zone 'America/Los_Angeles')::date)::date; k int;
BEGIN
  FOR k IN 0..2 LOOP
    v_m := (v_cur + (k||' month')::interval)::date;
    INSERT INTO bed_lease_payout_obligation (resident_id, facility_id, service_month, amount_owed, status, notes)
    SELECT r.resident_id, r.facility_id, v_m, r.monthly_payout, 'pending_mc', r.payout_model||' (auto roll-forward)'
    FROM bed_lease_payout_rate r
    WHERE r.status='active'
      AND r.payout_model <> 'flat_recup'                    -- recup is bounded by its 90-day window; don't roll it forward
      AND r.effective_start <= v_m
      AND coalesce(r.effective_end, date '2999-12-31') >= (v_m + interval '1 month')::date
      AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o WHERE o.resident_id=r.resident_id AND o.service_month=v_m)
      AND EXISTS (SELECT 1 FROM resident res WHERE res.id=r.resident_id AND coalesce(res.discharge_date, date '2999-12-31') > v_m);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_created := v_created + v_n;
  END LOOP;
  RETURN jsonb_build_object('obligations_created', v_created, 'through_month', (v_cur + interval '2 month')::date);
END; $function$;

-- ── sweep_bed_lease_payout_alerts (lines 8, 88) ─────────────────────────────
CREATE OR REPLACE FUNCTION public.sweep_bed_lease_payout_alerts()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE v_alerts int:=0; v_tasks int:=0; v_ares int:=0; v_tdone int:=0;
  v_mis int:=0; v_mtask int:=0; v_mres int:=0; v_mtdone int:=0;
  v_cur date := date_trunc('month', (now() at time zone 'America/Los_Angeles')::date)::date;
  v_exec uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
BEGIN
  UPDATE system_alert SET resolved_at=now(), resolved_notes='payout recorded', updated_at=now()
  WHERE alert_type='bed_lease_payout_due' AND resolved_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o WHERE o.id::text=system_alert.source_entity_id AND o.status<>'paid');
  GET DIAGNOSTICS v_ares = ROW_COUNT;

  UPDATE task SET status='approved', completed_flag=true, completed_datetime=now(), closed_at=now(), updated_at=now()
  WHERE source_entity_type='bed_lease_payout_obligation' AND status<>'approved'
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o WHERE o.id=task.source_entity_id AND o.status<>'paid');
  GET DIAGNOSTICS v_tdone = ROW_COUNT;

  INSERT INTO system_alert (alert_type, alert_domain, severity, resident_id, facility_id, title, description,
    context_key, action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action)
  SELECT 'bed_lease_payout_due','billing', CASE WHEN o.service_month<v_cur THEN 'critical' ELSE 'warning' END,
    o.resident_id, o.facility_id,
    'Bed-lease payout '||CASE WHEN o.service_month<v_cur THEN 'OVERDUE' ELSE 'due this month' END||': '
      ||coalesce((SELECT first_name||' '||last_name FROM resident WHERE id=o.resident_id),'resident')
      ||' — '||to_char(o.service_month,'Mon YYYY')||' ($'||round(o.amount_owed,2)||') to '||(SELECT name FROM facility WHERE id=o.facility_id),
    'Scheduled bed-lease payout is unpaid. Record it once sent.',
    'blpay_'||o.id::text,'/bed-lease','bed_lease_payout_obligation',o.id::text, now(),'sweep_bed_lease_payout_alerts'
  FROM bed_lease_payout_obligation o
  WHERE o.status<>'paid' AND o.service_month<=v_cur
    AND EXISTS (SELECT 1 FROM bed_lease_payout_rate r WHERE r.resident_id=o.resident_id AND r.payout_model='room_and_board'
        AND r.effective_start<=o.service_month AND coalesce(r.effective_end,date '2999-12-31')>o.service_month)
    AND NOT EXISTS (SELECT 1 FROM system_alert sa WHERE sa.context_key='blpay_'||o.id::text AND sa.resolved_at IS NULL);
  GET DIAGNOSTICS v_alerts = ROW_COUNT;

  INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  SELECT
    'Send bed-lease payout: '||coalesce((SELECT first_name||' '||last_name FROM resident WHERE id=o.resident_id),'resident')
      ||' — '||to_char(o.service_month,'Mon YYYY')||' ($'||round(o.amount_owed,2)||') to '||(SELECT name FROM facility WHERE id=o.facility_id),
    'Scheduled bed-lease payout is due this month. Send the ACH, then record it: Bed Lease → home → Record Payout.',
    'Payout sent to the home and recorded in the CRM.',
    (o.service_month + interval '1 month - 1 day')::date,
    'pending', CASE WHEN o.service_month<v_cur THEN 'high' ELSE 'normal' END, v_exec,
    o.resident_id, o.facility_id, 'manual','bed_lease_payout_obligation',o.id, now(), now(), now()
  FROM bed_lease_payout_obligation o
  WHERE o.status<>'paid' AND o.service_month<=v_cur
    AND EXISTS (SELECT 1 FROM bed_lease_payout_rate r WHERE r.resident_id=o.resident_id AND r.payout_model='room_and_board'
        AND r.effective_start<=o.service_month AND coalesce(r.effective_end,date '2999-12-31')>o.service_month)
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_entity_type='bed_lease_payout_obligation' AND t.source_entity_id=o.id AND t.status<>'approved');
  GET DIAGNOSTICS v_tasks = ROW_COUNT;

  UPDATE system_alert SET resolved_at=now(), resolved_notes='payout rate ended or resident back at home', updated_at=now()
  WHERE alert_type='bed_lease_payout_mismatch' AND resolved_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
                    WHERE pr.id::text=system_alert.source_entity_id AND pr.effective_end IS NULL AND pr.status='active'
                      AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id));
  GET DIAGNOSTICS v_mres = ROW_COUNT;

  UPDATE task SET status='approved', completed_flag=true, completed_datetime=now(), closed_at=now(), updated_at=now()
  WHERE source_entity_type='bed_lease_payout_rate' AND status NOT IN ('approved','cancelled')
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
                    WHERE pr.id=task.source_entity_id AND pr.effective_end IS NULL AND pr.status='active'
                      AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id));
  GET DIAGNOSTICS v_mtdone = ROW_COUNT;

  INSERT INTO system_alert (alert_type, alert_domain, severity, resident_id, facility_id, title, description,
    context_key, action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action)
  SELECT 'bed_lease_payout_mismatch','billing','critical', pr.resident_id, pr.facility_id,
    'Payout still active but resident '||CASE WHEN r.status<>'active' THEN 'is '||r.status ELSE 'moved to '||coalesce(af.name,'another home') END
      ||': '||r.first_name||' '||r.last_name||' — '||coalesce(pf.name,'home'),
    'Active bed-lease payout to '||coalesce(pf.name,'this home')||' but the resident is no longer there. Run Stop Payouts with the real move-out date before any more months are paid.',
    'blmismatch_'||pr.id::text,'/bed-lease','bed_lease_payout_rate',pr.id::text, now(),'sweep_bed_lease_payout_alerts'
  FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
  LEFT JOIN facility pf ON pf.id=pr.facility_id LEFT JOIN facility af ON af.id=r.assigned_facility_id
  WHERE pr.effective_end IS NULL AND pr.status='active'
    AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id)
    AND NOT EXISTS (SELECT 1 FROM system_alert sa WHERE sa.context_key='blmismatch_'||pr.id::text AND sa.resolved_at IS NULL);
  GET DIAGNOSTICS v_mis = ROW_COUNT;

  INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  SELECT 'Stop bed-lease payouts: '||r.first_name||' '||r.last_name||' is no longer at '||coalesce(pf.name,'the home'),
    'Resident '||CASE WHEN r.status<>'active' THEN 'is '||r.status ELSE 'is now at '||coalesce(af.name,'another home') END
      ||' but payouts to '||coalesce(pf.name,'the old home')||' are still active. Bed Lease → '||coalesce(pf.name,'home')||' → Stop Payouts with the real move-out date. Check nothing after that date was already paid.',
    'Payout rate ended at the correct move-out date; no overpayment outstanding.',
    (now() at time zone 'America/Los_Angeles')::date, 'pending', 'high', v_exec, pr.resident_id, pr.facility_id, 'auto','bed_lease_payout_rate', pr.id, now(), now(), now()
  FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
  LEFT JOIN facility pf ON pf.id=pr.facility_id LEFT JOIN facility af ON af.id=r.assigned_facility_id
  WHERE pr.effective_end IS NULL AND pr.status='active'
    AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id)
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_entity_type='bed_lease_payout_rate' AND t.source_entity_id=pr.id AND t.status NOT IN ('approved','cancelled'));
  GET DIAGNOSTICS v_mtask = ROW_COUNT;

  RETURN jsonb_build_object('alerts_created',v_alerts,'tasks_created',v_tasks,'alerts_resolved',v_ares,'tasks_completed',v_tdone,
    'mismatch_alerts_created',v_mis,'mismatch_tasks_created',v_mtask,'mismatch_alerts_resolved',v_mres,'mismatch_tasks_completed',v_mtdone,
    'as_of_month',v_cur);
END; $function$;

-- ── trg_move_history_stop_bed_lease_payouts (lines 34, 53) ──────────────────
CREATE OR REPLACE FUNCTION public.trg_move_history_stop_bed_lease_payouts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rate record; v_res text; v_from text; v_to text; v_result jsonb; v_paid int;
  v_moveout date; v_exec uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
BEGIN
  IF NEW.resident_id IS NULL OR NEW.from_facility_id IS NULL OR NEW.move_in_date IS NULL
     OR NEW.to_facility_id IS NOT DISTINCT FROM NEW.from_facility_id THEN RETURN NEW; END IF;

  SELECT * INTO v_rate FROM bed_lease_payout_rate
  WHERE resident_id = NEW.resident_id AND facility_id = NEW.from_facility_id
    AND effective_end IS NULL AND status = 'active'
  ORDER BY effective_start DESC LIMIT 1;
  IF v_rate.id IS NULL THEN RETURN NEW; END IF;

  v_moveout := NEW.move_in_date - 1;
  SELECT first_name||' '||last_name INTO v_res FROM resident WHERE id = NEW.resident_id;
  SELECT name INTO v_from FROM facility WHERE id = NEW.from_facility_id;
  SELECT name INTO v_to   FROM facility WHERE id = NEW.to_facility_id;

  BEGIN
    v_result := stop_bed_lease_payouts(NEW.resident_id, v_moveout);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
      resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
    VALUES ('ACTION NEEDED: stop bed-lease payouts — '||coalesce(v_res,'resident')||' left '||coalesce(v_from,'home'),
      coalesce(v_res,'Resident')||' transferred from '||coalesce(v_from,'?')||' to '||coalesce(v_to,'?')||' on '||to_char(NEW.move_in_date,'MM/DD/YYYY')
        ||'. Automatic Stop Payouts failed ('||SQLERRM||'). Open Bed Lease → '||coalesce(v_from,'home')||' → Stop Payouts, move-out '||to_char(v_moveout,'MM/DD/YYYY')||'.',
      'Payouts stopped at the old home; nothing queued after move-out.',
      (now() at time zone 'America/Los_Angeles')::date, 'pending', 'high', v_exec, NEW.resident_id, NEW.from_facility_id, 'auto', 'move_history', NEW.id, now(), now(), now());
    RETURN NEW;
  END;

  SELECT count(*) INTO v_paid FROM bed_lease_payout_obligation
  WHERE resident_id = NEW.resident_id AND facility_id = NEW.from_facility_id AND status = 'paid'
    AND ( service_month > date_trunc('month', v_moveout)::date
       OR (service_month = date_trunc('month', v_moveout)::date
           AND v_moveout < (service_month + interval '1 month - 1 day')::date) );

  INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  VALUES ('Bed-lease payouts stopped: '||coalesce(v_res,'resident')||' left '||coalesce(v_from,'home'),
    coalesce(v_res,'Resident')||' transferred from '||coalesce(v_from,'?')||' to '||coalesce(v_to,'?')||' on '||to_char(NEW.move_in_date,'MM/DD/YYYY')
      ||'. Payouts to '||coalesce(v_from,'the old home')||' stopped automatically after '||to_char(v_moveout,'MM/DD/YYYY')
      ||' ('||coalesce(v_result->>'future_obligations_deleted','0')||' future month(s) removed).'
      ||CASE WHEN v_paid > 0 THEN ' WARNING: '||v_paid||' month(s) at this home from '||to_char(v_moveout,'Mon YYYY')
           ||' on are already recorded as paid — the move-out month should be prorated. Check for overpayment.' ELSE '' END,
    'Confirm the move-out date and that no overpayment went to the old home.',
    (now() at time zone 'America/Los_Angeles')::date, 'pending', CASE WHEN v_paid > 0 THEN 'high' ELSE 'normal' END, v_exec,
    NEW.resident_id, NEW.from_facility_id, 'auto', 'move_history', NEW.id, now(), now(), now());
  RETURN NEW;
END; $function$;
