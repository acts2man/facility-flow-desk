-- ============================================================================
-- INVOICE COUNTER SELF-HEAL  (Part 1 of 2 — apply this BEFORE Part 2)
--
-- ⛔ REQUIRES OPERATOR AUTHORIZATION BEFORE IT IS APPLIED. It reissues two
--    PROTECTED numbering paths — both overloads of claim_invoice_number.
--    Apply order: THIS FILE, then 20260830000100_recuperative_90day_cap_guard.
--
-- ── THE DEFECT (silent miss) ────────────────────────────────────────────────
-- There are two claim_invoice_number overloads, and they disagree about where
-- the next sequence number comes from:
--
--   claim_invoice_number(text, int)          -- the RECURRING ENGINE's path
--     insert into invoice_sequence ... on conflict do update
--       set last_seq = invoice_sequence.last_seq + 1
--     -> trusts invoice_sequence.last_seq and NOTHING else.
--
--   claim_invoice_number(uuid, uuid, date, ...)  -- the UI "Create Invoice" and
--                                                -- "Credit Memo" RPC
--     select coalesce(max(<trailing seq>), 0) from accounting_invoice ...
--     -> computes ACTUAL MAX + 1 and never writes invoice_sequence back.
--
-- So every invoice minted from the UI advances the real max WITHOUT advancing
-- the counter. invoice_sequence.last_seq then sits BEHIND the real max. The
-- next recurring run claims last_seq + 1, which is a number the UI already
-- used, and the insert dies on accounting_invoice_llc_number_live_uq
-- (unique on (llc_id, number) where status <> 'void'). The resident SILENTLY
-- does not bill — no invoice, no alert, just a failed row in a batch.
--
-- Observed: the 7/15 and 8/15 misses, and the LLC-0003 / -0004 / -0005 / -0008
-- counter drift that was repaired by hand. As of this migration all 13 live
-- (llc_id, year) counters read drift = 0 — this change KEEPS them there
-- without a human in the loop.
--
-- ── THE FIX ─────────────────────────────────────────────────────────────────
-- 1a. claim_invoice_number(text,int) claims
--         GREATEST(invoice_sequence.last_seq, actual max used for llc+year) + 1
--     and writes that value back to invoice_sequence. Drift can no longer
--     survive a single claim, and a claim can no longer collide.
-- 1b. claim_invoice_number(uuid,uuid,...) — the UI path — stops computing its
--     own actual-max+1 and DELEGATES to the text overload, so the sequence is
--     advanced by construction. One numbering implementation, one format.
--
-- ── NUMBER FORMAT ───────────────────────────────────────────────────────────
-- The LLC prefix drops the dash: llc_id 'LLC-0007' -> 'LLC0007-INV-2026-0056'.
-- Both overloads produced this already (replace(llc_id,'-','') in one,
-- left(regexp_replace(upper(llc_id),'[^A-Z0-9]','','g'),7) in the other — they
-- agree on every live llc_id, all of which match 'LLC-000N'). After this
-- migration there is exactly ONE implementation of the format, so they cannot
-- drift apart on a future llc_id shape either.
--
-- ── WHY THE MAX SCAN IGNORES status ─────────────────────────────────────────
-- The unique indexes are PARTIAL (WHERE status <> 'void'), so a void number is
-- technically re-usable. The scan below deliberately counts void and
-- soft-deleted rows anyway: a number that was once issued to a payer is spent,
-- and re-issuing it would collide with the operator's own records. Scanning
-- every status keeps the sequence monotone. This matches what the UI overload
-- already did.
--
-- ── NOT TOUCHED ─────────────────────────────────────────────────────────────
-- Nothing from PR #701: reconcile_billing_dates, reconcile_billing_gaps,
-- anchor_usage_based_next_invoice_date, the billing_profile activation
-- trigger and the roll-forward guard are all untouched here.
-- generate_invoices_for_profile is NOT reissued in this file.
-- ============================================================================


-- ────────────────────────────────────────────────────────────────────────────
-- 1a. THE SEQUENCE CLAIM — self-healing
-- ────────────────────────────────────────────────────────────────────────────
create or replace function public.claim_invoice_number(p_llc_id text, p_year integer default null::integer)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_year     int := coalesce(p_year, (extract(year from (now() at time zone 'America/Los_Angeles')))::int);
  v_prefix   text;
  v_max_used int;
  v_seq      int;
begin
  if not exists (select 1 from llc where llc_id = p_llc_id) then
    raise exception 'Unknown llc_id: %', p_llc_id;
  end if;

  -- 'LLC-0007' -> 'LLC0007-INV-2026-'
  v_prefix := replace(p_llc_id, '-', '') || '-INV-' || v_year::text || '-';

  -- Serialize claims per (llc, year). The upsert below is already safe on its
  -- own (the ON CONFLICT row lock makes the GREATEST monotone), but holding the
  -- lock across the scan keeps the read and the write describing the same
  -- instant, which makes the dry-run output deterministic.
  perform pg_advisory_xact_lock(hashtextextended(p_llc_id || ':' || v_year::text, 0));

  -- The REAL high-water mark: the largest sequence actually present on an
  -- invoice number carrying this prefix, in ANY status. Keyed on the number's
  -- own prefix rather than on the llc_id column so that a row whose llc_id is
  -- wrong or null still cannot have its number handed out a second time.
  select coalesce(max((substring(number from length(v_prefix) + 1))::int), 0)
    into v_max_used
  from accounting_invoice
  where number like v_prefix || '%'
    and substring(number from length(v_prefix) + 1) ~ '^[0-9]+$';

  -- SELF-HEAL: GREATEST(counter, reality) + 1.
  --   no counter row yet -> v_max_used + 1
  --   counter behind      -> v_max_used + 1   (drift repaired in place)
  --   counter ahead/equal -> last_seq + 1     (normal steady state, no-op heal)
  insert into invoice_sequence (llc_id, year, last_seq)
  values (p_llc_id, v_year, v_max_used + 1)
  on conflict (llc_id, year)
  do update set last_seq = greatest(invoice_sequence.last_seq, v_max_used) + 1
  returning last_seq into v_seq;

  return v_prefix || lpad(v_seq::text, 4, '0');
end;
$function$;


-- ────────────────────────────────────────────────────────────────────────────
-- 1b. THE UI PATH — routed through the healed claim above
--
-- Signature and return payload are UNCHANGED. Call sites
-- (InvoiceFormDialog.claimNumber, CreditMemoDialog x2, all via
-- base44.functions.invoke("claimInvoiceNumber")) read res.data.id and
-- res.data.invoice_number and keep working untouched — this needs NO Lovable
-- publish. Every validation, every error message and the draft insert are
-- byte-identical to the live definition; the ONLY edits are:
--   - the local actual-max scan is deleted (it was the drift source), and
--   - v_candidate now comes from claim_invoice_number(v_llc_code, year).
--
-- The claim sits OUTSIDE the BEGIN/EXCEPTION block on purpose: the handler
-- rolls back the failed INSERT's subtransaction, but the sequence advance must
-- survive so a retry asks for a genuinely new number instead of re-offering
-- the one that just collided.
-- ────────────────────────────────────────────────────────────────────────────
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

  -- Kept only for the returned payload's 'llc_code' key (shape compatibility).
  -- The NUMBER's prefix is now owned entirely by claim_invoice_number(text,int).
  v_formatted_code := left(
    regexp_replace(upper(coalesce(v_llc.llc_id, v_llc_code)), '[^A-Z0-9]', '', 'g'),
    7
  );
  v_year := to_char(p_date, 'YYYY');

  FOR attempt IN 0..19 LOOP
    -- Self-healing claim; also advances invoice_sequence, which is the whole
    -- point of 1b. Deliberately outside the exception block below.
    v_candidate := claim_invoice_number(v_llc_code, v_year::int);
    v_seq       := (substring(v_candidate from '(\d+)$'))::int;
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
END $function$;
