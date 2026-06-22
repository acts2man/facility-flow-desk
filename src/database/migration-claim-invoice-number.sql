-- Migration: claim_invoice_number RPC + duplicate-proof unique index
-- =============================================================================
-- Purpose
--   Restore the manual-invoice "claim a number + create a draft" backend that
--   the resident Billing tab calls as `claimInvoiceNumber`. The original
--   Base44 function was deleted in the platform migration, leaving the frontend
--   strangler shim with no route ("[strangler] backend function
--   'claimInvoiceNumber' is not available off-platform (no RPC route)").
--
--   This reproduces the canonical claimInvoiceNumber behavior EXACTLY:
--     • LLC resolved from facility (assignment -> facility.llc_id), never resident.
--     • Per-LLC prefix:  upper(llc_id), strip non-alphanumeric, left 7 chars.
--     • Number format:   {CODE}-INV-{YYYY}-{NNNN}  (4-digit zero-padded sequence).
--     • Max-sequence scan over existing accounting_invoice numbers for the LLC.
--     • Creates a status='draft' AccountingInvoice and returns {id, invoice_number}.
--     • Reproduces the billing_profile active + date-range validation + messages.
--
--   Hardening beyond the JS original (which used best-effort read+verify+delete):
--     • A partial UNIQUE INDEX on (llc_id, number) WHERE status <> 'void' makes
--       duplicate live invoice numbers impossible at the database level.
--     • A pg_advisory_xact_lock keyed on (llc_id, year) serializes concurrent
--       claims so the max-seq scan is always accurate; a retry-on-unique_violation
--       loop is the durable backstop.
--
-- Deploy
--   1. Run the PRE-FLIGHT block below first (it self-aborts if duplicates exist).
--   2. Apply this whole file to Supabase (psql / SQL editor / migration runner).
--   3. Base44 Publish to ship the FUNCTION_ROUTES.claimInvoiceNumber route.
-- =============================================================================

-- ── PRE-FLIGHT: refuse to create the unique index over existing duplicates ────
-- If any non-void (llc_id, number) pair already appears more than once, this
-- raises and aborts the whole migration BEFORE the index is attempted, so we
-- never force a unique index over dirty data. Resolve the listed rows first.
DO $$
DECLARE
  dup_count integer;
  dup_list  text;
BEGIN
  SELECT count(*),
         string_agg(format('(llc_id=%s, number=%s, n=%s)', llc_id, number, c), ', ')
    INTO dup_count, dup_list
  FROM (
    SELECT llc_id, number, count(*) AS c
    FROM accounting_invoice
    WHERE coalesce(status, '') <> 'void'
      AND number IS NOT NULL
    GROUP BY llc_id, number
    HAVING count(*) > 1
  ) d;

  IF dup_count > 0 THEN
    RAISE EXCEPTION
      'Pre-flight FAILED: % duplicate non-void invoice number group(s) exist; resolve before adding the unique index: %',
      dup_count, dup_list;
  END IF;
END $$;

-- ── Partial unique index: hard guarantee against duplicate live numbers ───────
-- Void invoices are excluded so the collision-resolution path may safely void a
-- losing row and re-claim the same sequence.
CREATE UNIQUE INDEX IF NOT EXISTS accounting_invoice_llc_number_live_uq
  ON accounting_invoice (llc_id, number)
  WHERE status <> 'void';

-- ── RPC: claim_invoice_number ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_invoice_number(
  p_facility_id        uuid,
  p_customer_id        uuid,
  p_date               date DEFAULT current_date,
  p_resident_id        uuid DEFAULT NULL,
  p_billing_profile_id uuid DEFAULT NULL,
  p_payer_alias_id     uuid DEFAULT NULL,
  p_period_start       date DEFAULT NULL,
  p_period_end         date DEFAULT NULL,
  p_notes              text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_email     text;
  v_profile        billing_profile%ROWTYPE;
  v_facility       facility%ROWTYPE;
  v_llc            llc%ROWTYPE;
  v_llc_code       text;          -- raw facility.llc_id, e.g. 'LLC-0007'
  v_formatted_code text;          -- prefix code, e.g. 'LLC0007'
  v_year           text;
  v_prefix         text;
  v_max_seq        integer;
  v_candidate      text;
  v_id             uuid;
  v_seq            integer;
BEGIN
  -- Actor email from the request JWT (parity with the original created_by_email).
  v_user_email := coalesce(
    (current_setting('request.jwt.claims', true)::jsonb ->> 'email'),
    'system'
  );

  -- ── Required fields ─────────────────────────────────────────────────────────
  IF p_facility_id IS NULL THEN
    RAISE EXCEPTION 'Missing required field: facility_id — cannot derive llc_id without a facility. Ensure the resident has an active assignment.';
  END IF;
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'Missing required field: customer_id';
  END IF;

  -- ── billing_profile_id validation parity (active + date range) ──────────────
  IF p_billing_profile_id IS NOT NULL THEN
    SELECT * INTO v_profile FROM billing_profile WHERE id = p_billing_profile_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BillingProfile not found: %', p_billing_profile_id;
    END IF;
    IF v_profile.status <> 'active' THEN
      RAISE EXCEPTION 'Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile status is "%", must be "active".)', v_profile.status;
    END IF;
    -- Validate only against explicitly provided period dates (NOT invoice date),
    -- matching the original to avoid false rejections on backdated invoices.
    IF p_period_start IS NOT NULL AND v_profile.start_date IS NOT NULL
       AND v_profile.start_date > p_period_start THEN
      RAISE EXCEPTION 'Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile start_date % is after invoice period_start %.)', v_profile.start_date, p_period_start;
    END IF;
    IF p_period_end IS NOT NULL AND v_profile.end_date IS NOT NULL
       AND v_profile.end_date < p_period_end THEN
      RAISE EXCEPTION 'Selected billing profile is not valid for the invoice period. Please select an active profile with dates that cover the invoice period. (Reason: profile end_date % is before invoice period_end %.)', v_profile.end_date, p_period_end;
    END IF;
  END IF;

  -- ── Resolve LLC from facility (assignment -> facility -> llc_id) ─────────────
  SELECT * INTO v_facility FROM facility WHERE id = p_facility_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Facility not found: %. The resident''s assigned_facility_id may be stale or point to a deleted facility. Please reassign the resident to a bed.', p_facility_id;
  END IF;

  v_llc_code := v_facility.llc_id;   -- e.g. 'LLC-0007'
  IF v_llc_code IS NULL OR v_llc_code = '' THEN
    RAISE EXCEPTION 'Facility "%" (id=%) has no llc_id assigned. Please set an LLC on this facility before creating invoices.', v_facility.name, p_facility_id;
  END IF;

  -- NOTE on types: llc_id is TEXT (the human code, e.g. 'LLC-0007') on BOTH
  -- facility and accounting_invoice. The lookup below matches on the llc table's
  -- TEXT `llc_id` code column — NOT its uuid `id` primary key. Every llc_id
  -- comparison, the advisory-lock key, and the INSERT below are text throughout;
  -- only the row-id FKs (facility/customer/resident/profile/alias) are uuid.
  SELECT * INTO v_llc FROM llc WHERE llc_id = v_llc_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LLC record not found for code: %', v_llc_code;
  END IF;

  -- Prefix code: upper(llc_id), strip non-alphanumeric, first 7 chars. EXACT
  -- parity with the canonical formatter so numbers match existing system output.
  v_formatted_code := left(
    regexp_replace(upper(coalesce(v_llc.llc_id, v_llc_code)), '[^A-Z0-9]', '', 'g'),
    7
  );

  v_year   := to_char(p_date, 'YYYY');
  v_prefix := v_formatted_code || '-INV-' || v_year || '-';

  -- Serialize concurrent claims for this (llc, year) so the max-seq scan below
  -- is always accurate. Released automatically at transaction end.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_llc_code || ':' || v_year, 0));

  -- ── Max sequence for this LLC/year ──────────────────────────────────────────
  SELECT coalesce(max((substring(number FROM length(v_prefix) + 1))::int), 0)
    INTO v_max_seq
  FROM accounting_invoice
  WHERE llc_id = v_llc_code
    AND number LIKE v_prefix || '%'
    AND substring(number FROM length(v_prefix) + 1) ~ '^[0-9]+$';

  -- ── Claim + create draft, retry on the unique index as a backstop ───────────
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
      -- Another writer holds this number; try the next sequence.
      NULL;
    END;
  END LOOP;

  RAISE EXCEPTION 'Could not claim a unique invoice number after retries. Please try again.';
END $$;

-- Run as the function owner (DEFINER) so the cross-LLC scan + insert are not
-- blocked by row-level security; the app invokes this as an authenticated user.
GRANT EXECUTE ON FUNCTION public.claim_invoice_number(
  uuid, uuid, date, uuid, uuid, uuid, date, date, text
) TO authenticated, service_role;

COMMENT ON FUNCTION public.claim_invoice_number(
  uuid, uuid, date, uuid, uuid, uuid, date, date, text
) IS
  'Claims the next per-LLC invoice number ({CODE}-INV-{YYYY}-{NNNN}) and creates a '
  'status=draft accounting_invoice; returns jsonb {id, invoice_number, ...}. '
  'Replaces the deleted Base44 claimInvoiceNumber. Serialized by advisory lock and '
  'backstopped by the partial unique index accounting_invoice_llc_number_live_uq.';

-- ── Draft cleanup: sweep abandoned invoice-number reservations ────────────────
-- claim_invoice_number reserves a number by creating a status='draft', $0,
-- line-item-less row, which the dialog then promotes to 'open'. The dialog's
-- handleDiscard() already deletes the draft on a normal cancel/close, but it
-- CANNOT catch a hard crash, tab-close, dropped connection between claim and
-- promote/discard, or a failed discard — and CreditMemoDialog has no equivalent.
-- This sweep is the durable backstop so abandoned reservations never accumulate.
--
-- Strictly scoped to provably-empty reservations: status='draft' AND all money
-- fields zero AND NO line items AND NO payments AND older than the TTL. A real
-- in-progress draft (within the TTL) or any draft that gained line items / a
-- total is never touched. Promoted invoices are status='open', so excluded.
--
-- Schedule it (e.g. pg_cron every 15 min, or wire into the existing scheduler):
--   select cron.schedule('sweep-abandoned-invoice-drafts', '*/15 * * * *',
--                        $$select public.sweep_abandoned_invoice_drafts(60)$$);
CREATE OR REPLACE FUNCTION public.sweep_abandoned_invoice_drafts(
  p_older_than_minutes integer DEFAULT 60
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  WITH doomed AS (
    SELECT ai.id
    FROM accounting_invoice ai
    WHERE ai.status = 'draft'
      AND coalesce(ai.total, 0)    = 0
      AND coalesce(ai.subtotal, 0) = 0
      AND coalesce(ai.balance, 0)  = 0
      AND ai.created_at < now() - make_interval(mins => greatest(p_older_than_minutes, 0))
      AND NOT EXISTS (SELECT 1 FROM invoice_line_item li WHERE li.invoice_id = ai.id)
      AND NOT EXISTS (SELECT 1 FROM accounting_payment ap WHERE ap.invoice_id = ai.id)
  )
  DELETE FROM accounting_invoice a
  USING doomed d
  WHERE a.id = d.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END $$;

GRANT EXECUTE ON FUNCTION public.sweep_abandoned_invoice_drafts(integer)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.sweep_abandoned_invoice_drafts(integer) IS
  'Deletes abandoned invoice-number reservations: status=draft, $0, no line '
  'items, no payments, older than p_older_than_minutes (default 60). Backstop '
  'for claim_invoice_number drafts the dialog''s on-cancel cleanup cannot catch '
  '(crash / tab-close / dropped connection). Returns the row count deleted.';
