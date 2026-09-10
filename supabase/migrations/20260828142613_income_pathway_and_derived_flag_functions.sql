-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Stamp a pathway's template steps onto a resident.
CREATE OR REPLACE FUNCTION start_income_pathway(
  p_resident_id uuid, p_pathway_key text, p_started_by text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_pathway_id uuid; v_instance_id uuid;
BEGIN
  SELECT id INTO v_pathway_id FROM income_pathway WHERE key = p_pathway_key AND is_active;
  IF v_pathway_id IS NULL THEN RAISE EXCEPTION 'Unknown income pathway: %', p_pathway_key; END IF;

  SELECT id INTO v_instance_id FROM resident_income_pathway
   WHERE resident_id = p_resident_id AND pathway_id = v_pathway_id AND status = 'in_progress';
  IF v_instance_id IS NOT NULL THEN RETURN v_instance_id; END IF;

  INSERT INTO resident_income_pathway (resident_id, pathway_id, started_by)
  VALUES (p_resident_id, v_pathway_id, p_started_by) RETURNING id INTO v_instance_id;

  INSERT INTO resident_income_step
    (resident_income_pathway_id, pathway_step_id, step_number, name, owner_role,
     instructions, expected_days, is_wait_step, status)
  SELECT v_instance_id, s.id, s.step_number, s.name, s.owner_role,
         s.instructions, s.expected_days, s.is_wait_step,
         CASE WHEN s.step_number = 1 THEN 'in_progress' ELSE 'pending' END
  FROM income_pathway_step s
  WHERE s.pathway_id = v_pathway_id AND s.is_active
  ORDER BY s.step_number;

  PERFORM sync_resident_billing_flags(p_resident_id);
  RETURN v_instance_id;
END $$;

-- Complete a step; open the next one and set its due date from expected_days.
CREATE OR REPLACE FUNCTION complete_income_step(
  p_step_id uuid, p_completed_by text DEFAULT NULL, p_notes text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_instance_id uuid; v_step_number integer; v_resident_id uuid; v_remaining integer;
BEGIN
  UPDATE resident_income_step
     SET status='complete', completed_at=now(), completed_by=p_completed_by,
         notes=COALESCE(p_notes, notes), updated_at=now()
   WHERE id = p_step_id
   RETURNING resident_income_pathway_id, step_number INTO v_instance_id, v_step_number;

  IF v_instance_id IS NULL THEN RAISE EXCEPTION 'Income step not found: %', p_step_id; END IF;

  UPDATE resident_income_step
     SET status='in_progress',
         due_date = CASE WHEN expected_days IS NOT NULL
                         THEN (current_date + expected_days) ELSE due_date END,
         updated_at=now()
   WHERE resident_income_pathway_id = v_instance_id
     AND status='pending'
     AND step_number = (SELECT MIN(step_number) FROM resident_income_step
                         WHERE resident_income_pathway_id = v_instance_id AND status='pending');

  SELECT count(*) INTO v_remaining FROM resident_income_step
   WHERE resident_income_pathway_id = v_instance_id AND status NOT IN ('complete','skipped');

  IF v_remaining = 0 THEN
    UPDATE resident_income_pathway SET status='complete', completed_at=now(), updated_at=now()
     WHERE id = v_instance_id;
  END IF;

  SELECT resident_id INTO v_resident_id FROM resident_income_pathway WHERE id = v_instance_id;
  PERFORM sync_resident_billing_flags(v_resident_id);
END $$;

-- Recompute system-owned (derived) billing flags. Never touches manual flags.
CREATE OR REPLACE FUNCTION sync_resident_billing_flags(p_resident_id uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count integer;
BEGIN
  CREATE TEMP TABLE _want (resident_id uuid, rule_key text) ON COMMIT DROP;

  -- CEPS: billing contact points at a CEPS mailbox
  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'ceps' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND (bp.billing_contact_email ILIKE '%cepsonline.org%' OR bp.billing_contact_name ILIKE '%CEPS%')
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'charity' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND bp.payer_name = 'Charity (Subsidy)'
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'out_of_facility' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active AND bp.hold_services
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'rate_exception' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active AND bp.rate_exception
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT a.resident_id,
         CASE WHEN a.method_kind ILIKE '%ach%' OR a.method_kind ILIKE '%bank%'
              THEN 'autopay_ach' ELSE 'autopay_cc' END
    FROM resident_autopay a
   WHERE a.status = 'active'
     AND (p_resident_id IS NULL OR a.resident_id = p_resident_id);

  -- Income status: exactly one, most-advanced wins
  INSERT INTO _want
  SELECT r.id,
    CASE
      WHEN r.income_setup_status = 'approved' THEN 'income_established'
      WHEN r.income_setup_status = 'submitted_to_payee' THEN 'income_ceps_pending'
      WHEN r.income_setup_status IN ('needs_ssi_application','ssi_applied','ssi_approved','payee_service_needed')
           THEN 'income_in_process'
      WHEN COALESCE(r.income_setup_status,'') NOT IN ('no_income','na')
           AND EXISTS (SELECT 1 FROM billing_profile b
                        WHERE b.resident_id = r.id AND b.billing_active
                          AND coalesce(b.is_soft_deleted,false)=false
                          AND b.payer_name = 'Charity (Subsidy)')
           THEN 'income_none'
    END
  FROM resident r
  WHERE coalesce(r.is_soft_deleted,false)=false
    AND (p_resident_id IS NULL OR r.id = p_resident_id);

  DELETE FROM _want WHERE rule_key IS NULL;

  -- Remove derived flags no longer earned
  DELETE FROM resident_billing_flag rbf
   USING billing_flag bf
   WHERE rbf.billing_flag_id = bf.id
     AND rbf.source = 'derived'
     AND (p_resident_id IS NULL OR rbf.resident_id = p_resident_id)
     AND NOT EXISTS (SELECT 1 FROM _want w
                      WHERE w.resident_id = rbf.resident_id AND w.rule_key = bf.derived_rule_key);

  -- Add newly earned derived flags
  INSERT INTO resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source, created_by)
  SELECT DISTINCT w.resident_id, bf.id, bf.name, bf.group_key, 'derived', 'system'
    FROM _want w
    JOIN billing_flag bf ON bf.derived_rule_key = w.rule_key AND bf.is_active
   WHERE NOT EXISTS (SELECT 1 FROM resident_billing_flag x
                      WHERE x.resident_id = w.resident_id AND x.billing_flag_id = bf.id);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
