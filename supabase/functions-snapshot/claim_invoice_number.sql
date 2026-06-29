CREATE OR REPLACE FUNCTION public.claim_invoice_number(p_facility_id uuid, p_customer_id uuid, p_date date DEFAULT CURRENT_DATE, p_resident_id uuid DEFAULT NULL::uuid, p_billing_profile_id uuid DEFAULT NULL::uuid, p_payer_alias_id uuid DEFAULT NULL::uuid, p_period_start date DEFAULT NULL::date, p_period_end date DEFAULT NULL::date, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_email     text;
  v_profile        billing_profile%ROWTYPE;
  v_facility       facility%ROWTYPE;
  v_llc            llc%ROWTYPE;
  v_llc_code       text;
  v_formatted_code text;
  v_year           text;
  v_prefix         text;
  v_max_seq        integer;
  v_candidate      text;
  v_id             uuid;
  v_seq            integer;
BEGIN
  v_user_email := coalesce(
    (current_setting('request.jwt.claims', true)::jsonb ->> 'email'),
    'system'
  );

  IF p_facility_id IS NULL THEN
    RAISE EXCEPTION 'Missing required field: facility_id — cannot derive llc_id without a facility. Ensure the resident has an active assignment.';
  END IF;
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'Missing required field: customer_id';
  END IF;

  IF p_billing_profile_id IS NOT NULL THEN
    SELECT * INTO v_profile FROM billing_profile WHERE id = p_billing_profile_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BillingProfile not found: %', p_billing_profile_id;
    END IF;
    IF v_profile.status <> 'active' THEN
      RAISE EXCEPTION 'Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile status is "%", must be "active".)', v_profile.status;
    END IF;
    IF p_period_start IS NOT NULL AND v_profile.start_date IS NOT NULL
       AND v_profile.start_date > p_period_start THEN
      RAISE EXCEPTION 'Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile start_date % is after invoice period_start %.)', v_profile.start_date, p_period_start;
    END IF;
    IF p_period_end IS NOT NULL AND v_profile.end_date IS NOT NULL
       AND v_profile.end_date < p_period_end THEN
      RAISE EXCEPTION 'Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile end_date % is before invoice period_end %.)', v_profile.end_date, p_period_end;
    END IF;
  END IF;

  SELECT * INTO v_facility FROM facility WHERE id = p_facility_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Facility not found: %. The resident''s assigned_facility_id may be stale or point to a deleted facility. Please reassign the resident to a bed.', p_facility_id;
  END IF;
  v_llc_code := v_facility.llc_id;
  IF v_llc_code IS NULL OR v_llc_code = '' THEN
    RAISE EXCEPTION 'Facility "%" (id=%) has no llc_id assigned. Please set an LLC on this facility before creating invoices.', v_facility.name, p_facility_id;
  END IF;

  SELECT * INTO v_llc FROM llc WHERE llc_id = v_llc_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LLC record not found for code: %', v_llc_code;
  END IF;

  v_formatted_code := left(
    regexp_replace(upper(coalesce(v_llc.llc_id, v_llc_code)), '[^A-Z0-9]', '', 'g'),
    7
  );
  v_year   := to_char(p_date, 'YYYY');
  v_prefix := v_formatted_code || '-INV-' || v_year || '-';

  PERFORM pg_advisory_xact_lock(hashtextextended(v_llc_code || ':' || v_year, 0));

  SELECT coalesce(max((substring(number FROM length(v_prefix) + 1))::int), 0)
    INTO v_max_seq
  FROM accounting_invoice
  WHERE llc_id = v_llc_code
    AND number LIKE v_prefix || '%'
    AND substring(number FROM length(v_prefix) + 1) ~ '^[0-9]+$';

  FOR attempt IN 0..19 LOOP
    v_seq       := v_max_seq + 1 + attempt;
    v_candidate := v_prefix || lpad(v_seq::text, 4, '0');
    BEGIN
      INSERT INTO accounting_invoice (
        llc_id, facility_id, customer_id, number, date,
        status, invoice_type, total, subtotal, tax, balance, amount_paid,
        created_by_email, resident_id, billing_profile_id, payer_alias_id, notes
      )
      VALUES (
        v_llc_code, p_facility_id, p_customer_id, v_candidate, p_date,
        'draft', 'standard', 0, 0, 0, 0, 0,
        v_user_email, p_resident_id, p_billing_profile_id, p_payer_alias_id, p_notes
      )
      RETURNING id INTO v_id;
      RETURN jsonb_build_object(
        'id',             v_id,
        'invoice_number', v_candidate,
        'seq',            v_seq,
        'llc_code',       v_formatted_code,
        'llc_id',         v_llc_code,
        'facility_id',    p_facility_id,
        'year',           v_year,
        'status',         'draft'
      );
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;

  RAISE EXCEPTION 'Could not claim a unique invoice number after retries. Please try again.';
END $function$
