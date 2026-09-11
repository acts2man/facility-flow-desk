-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.payout_paying_llc(
  p_staff_id    uuid,
  p_facility_id uuid
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $ppl$
  SELECT coalesce(st.payout_llc_override, f.llc_id)
    FROM facility f
    LEFT JOIN staff st ON st.id = p_staff_id
   WHERE f.id = p_facility_id;
$ppl$;

COMMENT ON FUNCTION public.payout_paying_llc(uuid, uuid) IS
  'The company that pays this worker for work done at this home: coalesce(staff.payout_llc_override, facility.llc_id). The same expression get_period_payout_preview and get_outstanding_payouts inline. Every payout-run path that derives a paying company from a facility calls this, so the run and the preview cannot disagree about who pays whom.';

GRANT EXECUTE ON FUNCTION public.payout_paying_llc(uuid, uuid) TO authenticated, service_role;

DO $patch$
DECLARE
  r          record;
  v_oid      oid;
  v_def      text;
  v_new      text;
  v_n_old    int;
  v_n_new    int;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('generate_disbursement_batch',
       'p_period_start date, p_period_end date, p_llc_id text, p_mark_paid boolean, p_dry_run boolean',
       'select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;',
       'select public.payout_paying_llc(rec.staff_id, rec.facility_id), f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;',
       2),
      ('mark_disbursement_entry_paid',
       'p_entry_id uuid, p_payment_method text, p_payment_reference text, p_paid_date date, p_bank_account_id uuid, p_category_id uuid, p_memo_note text, p_payment_status text',
       'SELECT f.llc_id INTO v_facility_llc FROM facility f WHERE f.id = v_entry.facility_id;',
       'v_facility_llc := public.payout_paying_llc(v_entry.staff_id, v_entry.facility_id);',
       1),
      ('get_payout_run_entries',
       'p_batch_id uuid',
       'COALESCE(de.llc_id, db.llc_id, f.llc_id)',
       'COALESCE(de.llc_id, db.llc_id, public.payout_paying_llc(de.staff_id, de.facility_id))',
       2)
    ) AS t(proname, args, needle, replacement, expected)
  LOOP
    SELECT p.oid INTO v_oid
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = r.proname
       AND pg_get_function_identity_arguments(p.oid) = r.args;

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'public.%(%) does not exist - refusing to patch a function that is not there',
        r.proname, r.args;
    END IF;

    v_def := pg_get_functiondef(v_oid);

    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    v_n_new := (length(v_def) - length(replace(v_def, r.replacement, ''))) / length(r.replacement);

    IF v_n_old = 0 AND v_n_new = r.expected THEN
      RAISE NOTICE '% is already patched (% call(s) to payout_paying_llc) - left alone',
        r.proname, v_n_new;
      CONTINUE;
    END IF;

    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.%: expected % occurrence(s) of the old expression, found %. The live function is not what this migration was written against - look before rewriting it.',
        r.proname, r.expected, v_n_old;
    END IF;

    v_new := replace(v_def, r.needle, r.replacement);

    IF (length(v_new) - length(replace(v_new, r.needle, ''))) / length(r.needle) <> 0 THEN
      RAISE EXCEPTION 'Patch of public.% left the old expression behind', r.proname;
    END IF;
    IF (length(v_new) - length(replace(v_new, r.replacement, ''))) / length(r.replacement) <> r.expected THEN
      RAISE EXCEPTION 'Patch of public.% did not produce % replacement(s)', r.proname, r.expected;
    END IF;
    IF length(v_new) <> length(v_def)
                        + r.expected * (length(r.replacement) - length(r.needle)) THEN
      RAISE EXCEPTION 'Patch of public.% changed the definition length unexpectedly', r.proname;
    END IF;

    EXECUTE v_new;
    RAISE NOTICE 'Patched public.% - % occurrence(s) now resolve the paying company through payout_paying_llc',
      r.proname, r.expected;
  END LOOP;
END
$patch$;

CREATE OR REPLACE FUNCTION public.payout_run_discard(
  p_batch_id uuid,
  p_reason   text,
  p_dry_run  boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  b                record;
  v_reason         text;
  v_entries        int;
  v_total          numeric;
  v_workers        jsonb;
  v_paid_workers   text;
  v_adj_ids        uuid[];
  v_adj_returned   int := 0;
  v_tc_before      int;
  v_tc_after       int;
  v_inst_before    int;
  v_inst_after     int;
  v_tc_on_batch    int;
BEGIN
  PERFORM public.assert_payout_run_access();

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Discarding a draft needs a reason';
  END IF;

  SELECT * INTO b FROM disbursement_batch WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payout run not found';
  END IF;

  IF b.status IS DISTINCT FROM 'draft' THEN
    IF b.status = 'exported' THEN
      RAISE EXCEPTION 'This is a legacy exported batch, not a draft payout run - it is not discarded here';
    END IF;
    RAISE EXCEPTION
      'This payout run is %, so it cannot be discarded - only a draft can. Unwind a % run through the void path on each payment instead.',
      b.status, b.status;
  END IF;

  SELECT string_agg(DISTINCT COALESCE(NULLIF(btrim(e.staff_name), ''), 'a worker'), ', '
                    ORDER BY COALESCE(NULLIF(btrim(e.staff_name), ''), 'a worker'))
    INTO v_paid_workers
    FROM disbursement_entry e
   WHERE e.batch_id = p_batch_id
     AND (COALESCE(e.payment_status, 'pending') <> 'pending'
          OR e.paid_at IS NOT NULL
          OR e.check_register_id IS NOT NULL
          OR e.contractor_payment_id IS NOT NULL);
  IF v_paid_workers IS NOT NULL THEN
    RAISE EXCEPTION
      'This draft already has recorded payments (%) - void those first. A draft with money against it is not discarded.',
      v_paid_workers;
  END IF;

  SELECT string_agg(DISTINCT COALESCE(cr.check_number, '(no number)'), ', ')
    INTO v_paid_workers
    FROM check_register cr
    JOIN disbursement_entry e ON e.id = cr.disbursement_entry_id
   WHERE e.batch_id = p_batch_id;
  IF v_paid_workers IS NOT NULL THEN
    RAISE EXCEPTION
      'The check register still points at lines on this draft (%) - void those first.',
      v_paid_workers;
  END IF;

  SELECT count(*) INTO v_tc_on_batch
    FROM timecard t WHERE t.disbursement_batch_id = p_batch_id;
  IF v_tc_on_batch > 0 THEN
    RAISE EXCEPTION
      'This draft has % time report day(s) settled to it - that is not a draft, and discarding it would strand them.',
      v_tc_on_batch;
  END IF;

  SELECT count(*)::int,
         COALESCE(sum(COALESCE(e.net_disbursement, e.gross_disbursement, 0)), 0),
         COALESCE(jsonb_agg(jsonb_build_object(
           'entry_id', e.id,
           'staff_id', e.staff_id,
           'worker',   COALESCE(NULLIF(btrim(e.staff_name), ''), '(unnamed)'),
           'llc_id',   e.llc_id,
           'net',      e.net_disbursement)
           ORDER BY e.staff_name), '[]'::jsonb)
    INTO v_entries, v_total, v_workers
    FROM disbursement_entry e
   WHERE e.batch_id = p_batch_id;

  SELECT COALESCE(array_agg(a.id), '{}'::uuid[])
    INTO v_adj_ids
    FROM staff_payroll_adjustment a
   WHERE a.applied_batch_id = p_batch_id AND a.applied;

  SELECT count(*) INTO v_tc_before
    FROM timecard t
    JOIN facility f ON f.id = t.facility_id
    JOIN staff st   ON st.id = t.staff_id
   WHERE t.work_date BETWEEN b.period_start AND b.period_end
     AND t.status = 'approved'
     AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id;

  SELECT count(*) INTO v_inst_before
    FROM staff_loan_installment i
   WHERE i.period_start = b.period_start AND i.period_end = b.period_end;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'ok', true, 'dry_run', true, 'batch_id', p_batch_id,
      'llc_id', b.llc_id, 'llc_name', public.payout_llc_label(b.llc_id),
      'period_start', b.period_start, 'period_end', b.period_end,
      'entry_count', v_entries,
      'total_net', round(v_total, 2),
      'workers', v_workers,
      'adjustments_to_hand_back', COALESCE(array_length(v_adj_ids, 1), 0),
      'timecards_touched', 0,
      'loan_installments_touched', 0,
      'reason', v_reason);
  END IF;

  IF COALESCE(array_length(v_adj_ids, 1), 0) > 0 THEN
    UPDATE staff_payroll_adjustment
       SET applied = false, applied_at = NULL, applied_batch_id = NULL
     WHERE id = ANY(v_adj_ids);
    GET DIAGNOSTICS v_adj_returned = ROW_COUNT;
  END IF;

  DELETE FROM disbursement_entry WHERE batch_id = p_batch_id;
  DELETE FROM disbursement_batch WHERE id = p_batch_id;

  SELECT count(*) INTO v_tc_after
    FROM timecard t
    JOIN facility f ON f.id = t.facility_id
    JOIN staff st   ON st.id = t.staff_id
   WHERE t.work_date BETWEEN b.period_start AND b.period_end
     AND t.status = 'approved'
     AND public.payout_paying_llc(t.staff_id, t.facility_id) = b.llc_id;

  SELECT count(*) INTO v_inst_after
    FROM staff_loan_installment i
   WHERE i.period_start = b.period_start AND i.period_end = b.period_end;

  IF v_tc_after <> v_tc_before THEN
    RAISE EXCEPTION
      'Discarding the draft changed the approved time report count for % (% -> %). Rolled back.',
      public.payout_llc_label(b.llc_id), v_tc_before, v_tc_after;
  END IF;
  IF v_inst_after <> v_inst_before THEN
    RAISE EXCEPTION
      'Discarding the draft changed the loan installment count for this period (% -> %). Rolled back.',
      v_inst_before, v_inst_after;
  END IF;

  INSERT INTO public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, field_changes, notes
  )
  SELECT now(), auth.uid(), up.email,
         NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), ''),
         'user', 'mutation', 'payout_run_discard', 'disbursement_batch', p_batch_id::text,
         jsonb_build_object(
           'llc_id', b.llc_id,
           'llc_name', public.payout_llc_label(b.llc_id),
           'period_start', b.period_start,
           'period_end', b.period_end,
           'status', b.status,
           'entry_count', v_entries,
           'total_net', round(v_total, 2),
           'workers', v_workers,
           'adjustments_handed_back', v_adj_returned),
         v_reason
    FROM (SELECT auth.uid() AS id) k
    LEFT JOIN user_profile up ON up.id = k.id;

  RETURN jsonb_build_object(
    'ok', true, 'dry_run', false, 'batch_id', p_batch_id,
    'llc_id', b.llc_id, 'llc_name', public.payout_llc_label(b.llc_id),
    'period_start', b.period_start, 'period_end', b.period_end,
    'entries_deleted', v_entries,
    'total_net', round(v_total, 2),
    'workers', v_workers,
    'adjustments_handed_back', v_adj_returned,
    'timecards_touched', 0,
    'loan_installments_touched', 0,
    'approved_timecards_unchanged', v_tc_before,
    'reason', v_reason);
END;
$function$;

COMMENT ON FUNCTION public.payout_run_discard(uuid, text, boolean) IS
  'Throws away a DRAFT payout run: its disbursement_entry rows and its disbursement_batch row, plus a hand-back of the staff_payroll_adjustment rows that build marked applied. Touches no timecard, no loan and no ledger row, and PROVES it by asserting the approved-timecard and loan-installment counts are identical before and after. Refuses anything but draft, refuses a draft with any recorded payment on it, and requires a typed reason, which is written to audit_log.';

REVOKE EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.payout_run_discard(uuid, text, boolean) TO authenticated, service_role;

DO $discard$
DECLARE
  r             record;
  v_entries     int;
  v_total       numeric;
  v_workers     jsonb;
  v_adj_ids     uuid[];
  v_adj_back    int;
  v_tc_before   int;
  v_tc_after    int;
  v_n           int := 0;
BEGIN
  FOR r IN
    SELECT b.id, b.llc_id, b.period_start, b.period_end, b.status
      FROM public.disbursement_batch b
     WHERE b.period_start = DATE '2026-08-22'
       AND b.period_end   = DATE '2026-09-04'
       AND b.status = 'draft'
       AND b.approved_at IS NULL
       AND b.approved_by IS NULL
       AND b.closed_at   IS NULL
       AND b.closed_by   IS NULL
       AND NOT EXISTS (
             SELECT 1 FROM public.disbursement_entry e
              WHERE e.batch_id = b.id
                AND (COALESCE(e.payment_status, 'pending') <> 'pending'
                     OR e.paid_at IS NOT NULL
                     OR e.check_register_id IS NOT NULL
                     OR e.contractor_payment_id IS NOT NULL))
       AND NOT EXISTS (
             SELECT 1 FROM public.timecard t WHERE t.disbursement_batch_id = b.id)
       AND NOT EXISTS (
             SELECT 1 FROM public.check_register cr
              JOIN public.disbursement_entry e ON e.id = cr.disbursement_entry_id
             WHERE e.batch_id = b.id)
  LOOP
    SELECT count(*)::int,
           COALESCE(sum(COALESCE(e.net_disbursement, e.gross_disbursement, 0)), 0),
           COALESCE(jsonb_agg(jsonb_build_object(
             'worker', COALESCE(NULLIF(btrim(e.staff_name), ''), '(unnamed)'),
             'llc_id', e.llc_id,
             'net',    e.net_disbursement) ORDER BY e.staff_name), '[]'::jsonb)
      INTO v_entries, v_total, v_workers
      FROM public.disbursement_entry e
     WHERE e.batch_id = r.id;

    SELECT COALESCE(array_agg(a.id), '{}'::uuid[]) INTO v_adj_ids
      FROM public.staff_payroll_adjustment a
     WHERE a.applied_batch_id = r.id AND a.applied;

    SELECT count(*) INTO v_tc_before
      FROM public.timecard t
     WHERE t.work_date BETWEEN r.period_start AND r.period_end
       AND t.status = 'approved'
       AND public.payout_paying_llc(t.staff_id, t.facility_id) = r.llc_id;

    v_adj_back := 0;
    IF COALESCE(array_length(v_adj_ids, 1), 0) > 0 THEN
      UPDATE public.staff_payroll_adjustment
         SET applied = false, applied_at = NULL, applied_batch_id = NULL
       WHERE id = ANY(v_adj_ids);
      GET DIAGNOSTICS v_adj_back = ROW_COUNT;
    END IF;

    DELETE FROM public.disbursement_entry WHERE batch_id = r.id;
    DELETE FROM public.disbursement_batch WHERE id = r.id;

    SELECT count(*) INTO v_tc_after
      FROM public.timecard t
     WHERE t.work_date BETWEEN r.period_start AND r.period_end
       AND t.status = 'approved'
       AND public.payout_paying_llc(t.staff_id, t.facility_id) = r.llc_id;

    IF v_tc_after <> v_tc_before THEN
      RAISE EXCEPTION
        'Discarding draft % changed the approved time report count for % (% to %). Rolled back.',
        r.id, r.llc_id, v_tc_before, v_tc_after;
    END IF;

    INSERT INTO public.audit_log (
      occurred_at, actor_id, actor_name, source,
      event_category, action, entity_type, entity_id, field_changes, notes
    ) VALUES (
      now(), NULL, 'Migration 20260904130000', 'automation',
      'mutation', 'payout_run_discard', 'disbursement_batch', r.id::text,
      jsonb_build_object(
        'llc_id', r.llc_id,
        'period_start', r.period_start,
        'period_end', r.period_end,
        'status', r.status,
        'entry_count', v_entries,
        'total_net', round(v_total, 2),
        'workers', v_workers,
        'adjustments_handed_back', v_adj_back),
      'Rebuilt: drafted before payout_llc_override was honoured, so workers with an override sat on the wrong company run (migration 20260904130000).'
    );

    v_n := v_n + 1;
    RAISE NOTICE 'Discarded draft payout run % for % - % entries, % net, % adjustment(s) handed back, % approved time reports untouched',
      r.id, r.llc_id, v_entries, round(v_total, 2), v_adj_back, v_tc_before;
  END LOOP;

  IF v_n = 0 THEN
    RAISE NOTICE 'No discardable draft payout run for 2026-08-22 to 2026-09-04 - nothing to do.';
  END IF;
END
$discard$;

NOTIFY pgrst, 'reload schema';
