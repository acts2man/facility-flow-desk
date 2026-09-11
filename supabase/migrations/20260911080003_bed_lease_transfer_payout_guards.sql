-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ===== GUARD 1: transfer out of a bed-lease home auto-stops payouts =====
CREATE OR REPLACE FUNCTION public.trg_move_history_stop_bed_lease_payouts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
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
      CURRENT_DATE, 'pending', 'high', v_exec, NEW.resident_id, NEW.from_facility_id, 'auto', 'move_history', NEW.id, now(), now(), now());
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
    CURRENT_DATE, 'pending', CASE WHEN v_paid > 0 THEN 'high' ELSE 'normal' END, v_exec,
    NEW.resident_id, NEW.from_facility_id, 'auto', 'move_history', NEW.id, now(), now(), now());
  RETURN NEW;
END; $fn$;

DROP TRIGGER IF EXISTS move_history_stop_bed_lease_payouts ON public.move_history;
CREATE TRIGGER move_history_stop_bed_lease_payouts AFTER INSERT ON public.move_history
FOR EACH ROW EXECUTE FUNCTION public.trg_move_history_stop_bed_lease_payouts();

-- ===== GUARD 3: Record Payout refuses months after the resident left the home =====
CREATE OR REPLACE FUNCTION public.record_bed_lease_payout(p_facility_id uuid, p_resident_id uuid, p_amount numeric, p_send_date date, p_reference text, p_memo text, p_obligation_ids uuid[])
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $fn$
DECLARE v_payment_id uuid; v_bad int; v_count int; v_memo text; v_blocked text;
BEGIN
  IF p_obligation_ids IS NULL OR array_length(p_obligation_ids,1) IS NULL THEN
    RAISE EXCEPTION 'At least one month must be selected'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be greater than zero'; END IF;

  SELECT count(*) INTO v_bad FROM bed_lease_payout_obligation
  WHERE id = ANY(p_obligation_ids)
    AND (resident_id <> p_resident_id OR facility_id <> p_facility_id OR status = 'paid');
  IF v_bad > 0 THEN RAISE EXCEPTION 'Selected months are already paid or do not belong to this resident/home'; END IF;

  SELECT string_agg(to_char(o.service_month,'Mon YYYY'), ', ' ORDER BY o.service_month) INTO v_blocked
  FROM bed_lease_payout_obligation o
  WHERE o.id = ANY(p_obligation_ids) AND (
    EXISTS (SELECT 1 FROM move_history mh
            WHERE mh.resident_id = o.resident_id AND mh.from_facility_id = o.facility_id
              AND mh.move_in_date <= o.service_month
              AND NOT EXISTS (SELECT 1 FROM move_history mb
                              WHERE mb.resident_id = o.resident_id AND mb.to_facility_id = o.facility_id
                                AND mb.move_in_date > mh.move_in_date
                                AND mb.move_in_date < (o.service_month + interval '1 month')))
    OR EXISTS (SELECT 1 FROM resident r WHERE r.id = o.resident_id
               AND r.discharge_date IS NOT NULL AND r.discharge_date < o.service_month));
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'Blocked: this resident was no longer at this home for % (transferred or discharged). Nothing is owed to this home for that month — run Stop Payouts instead.', v_blocked;
  END IF;

  v_memo := NULLIF(p_memo,'');
  IF v_memo IS NULL THEN
    SELECT (SELECT first_name||' '||last_name FROM resident WHERE id=p_resident_id)||' — '||
      string_agg(to_char(service_month,'Mon YYYY'), ', ' ORDER BY service_month)
    INTO v_memo FROM bed_lease_payout_obligation WHERE id = ANY(p_obligation_ids);
  END IF;

  INSERT INTO bed_lease_payout_payment
    (facility_id, resident_id, home_name, memo, amount, send_date, status, counts, expense_category_id, notes)
  VALUES (p_facility_id, p_resident_id, (SELECT name FROM facility WHERE id = p_facility_id),
    COALESCE(v_memo,'Bed-lease payout'), p_amount, p_send_date, 'paid', true,
    '2f698a59-9b2c-469e-b3a5-58a6da95437b', NULLIF(p_reference,''))
  RETURNING id INTO v_payment_id;

  UPDATE bed_lease_payout_obligation
  SET status='paid', paid_date=p_send_date, payout_payment_id=v_payment_id,
      paid_in_advance = (service_month > date_trunc('month', CURRENT_DATE)::date), updated_at=now()
  WHERE id = ANY(p_obligation_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object('payment_id', v_payment_id, 'obligations_marked', v_count, 'memo', COALESCE(v_memo,'Bed-lease payout'));
END; $fn$;

-- ===== GUARD 2: daily sweep flags active payouts for residents no longer at that home =====
CREATE OR REPLACE FUNCTION public.sweep_bed_lease_payout_alerts()
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $fn$
DECLARE v_alerts int:=0; v_tasks int:=0; v_ares int:=0; v_tdone int:=0;
  v_mis int:=0; v_mtask int:=0; v_mres int:=0; v_mtdone int:=0;
  v_cur date := date_trunc('month', CURRENT_DATE)::date;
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
    CURRENT_DATE, 'pending', 'high', v_exec, pr.resident_id, pr.facility_id, 'auto','bed_lease_payout_rate', pr.id, now(), now(), now()
  FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
  LEFT JOIN facility pf ON pf.id=pr.facility_id LEFT JOIN facility af ON af.id=r.assigned_facility_id
  WHERE pr.effective_end IS NULL AND pr.status='active'
    AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id)
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_entity_type='bed_lease_payout_rate' AND t.source_entity_id=pr.id AND t.status NOT IN ('approved','cancelled'));
  GET DIAGNOSTICS v_mtask = ROW_COUNT;

  RETURN jsonb_build_object('alerts_created',v_alerts,'tasks_created',v_tasks,'alerts_resolved',v_ares,'tasks_completed',v_tdone,
    'mismatch_alerts_created',v_mis,'mismatch_tasks_created',v_mtask,'mismatch_alerts_resolved',v_mres,'mismatch_tasks_completed',v_mtdone,
    'as_of_month',v_cur);
END; $fn$;
