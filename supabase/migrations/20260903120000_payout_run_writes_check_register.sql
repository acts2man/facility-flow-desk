-- ── Payout run part 6 — the check register writes itself ────────────────────
--
-- REBASED ONTO #713. That PR landed the payout-run state machine, the
-- /payout-runs screen and the payment columns on disbursement_entry while this
-- branch was in flight. This migration no longer re-declares any of that: it
-- reuses #713's columns by their exact names, REPLACES two of its functions in
-- place (payout_run_mark_paid, get_payout_run_entries) rather than overloading
-- them, and adds only what #713 has no counterpart for — the register write,
-- the 1099 ledger write, and the void / reissue lineage. Section 1 lists the
-- column-by-column reconciliation; sections 10 and 11 the function-level one.
--
-- WHAT THIS DOES
-- Marking a worker paid on the payout run no longer stops at the disbursement
-- ledger. It writes an outgoing-payment row into public.check_register in the
-- same transaction, so the reconciliation view that reads that table finally
-- sees the money leaving the account.
--
-- THIS IS NOT CHECK-ONLY. Every method goes in: live check, direct deposit /
-- ACH, Zelle, cash, other. check_register.method carries the distinction.
-- Writing only paper checks would leave the majority of outgoing contractor
-- money invisible to the very view this write exists to feed — 39 of the 519
-- rows already in the register are ACH and one is Zelle, so the table has never
-- been checks-only in practice either.
--
-- THE LINK RUNS BOTH WAYS
--   disbursement_entry.check_register_id  ->  check_register.id
--   check_register.disbursement_entry_id  ->  disbursement_entry.id
-- Voiding either side voids the other, and the reason is carried across. That
-- is enforced by triggers, not by the UI, so a void typed straight into
-- /check-register cascades exactly like a void issued from the payout run.
-- Without the back-link the first reissued check leaves an orphan on one side.
--
-- REISSUE voids both rows and writes a NEW pair (a fresh disbursement_entry
-- cloned from the voided one, plus its own register row). A voided row is never
-- edited back to life — mark_disbursement_entry_paid() refuses a voided entry.
--
-- THE 1099 LEDGER COMES ALONG. public.contractor_payment (20260901120000) is
-- the source of truth for 1099 totals and the staff-file Payout History card,
-- and it was backfilled from check_register by a one-shot migration. A payout
-- that wrote only the register row would therefore be money that left the bank
-- and never reached a 1099. So the same call writes the ledger row too, linked
-- by contractor_payment.check_register_id (already unique when present, so a
-- payment can never be counted twice).
--
-- STILL OUT OF SCOPE (deliberately): matched_bank_transaction_id is never
-- populated here and no matching against bank_transaction is built. The columns
-- exist on both tables so the matcher can be added later without another
-- migration.

-- ---------------------------------------------------------------------------
-- 1. disbursement_entry — the links to the register and the 1099 ledger
-- ---------------------------------------------------------------------------

-- ── WHAT THIS MIGRATION DOES **NOT** ADD ────────────────────────────────────
-- PR #713 (20260902130000_disbursement_payment_fields.sql) already owns the
-- payment columns on disbursement_entry, and this migration reuses them by
-- their exact names rather than adding its own:
--
--   payment_method  paid_date  payment_reference  payment_status
--   paid_by         paid_at    matched_bank_transaction_id  payment_note
--
-- Two of those differ from what this branch originally chose, and the
-- difference is not cosmetic:
--
--   payment_status — #713's vocabulary is
--                    pending | sent | cleared | returned | voided,
--                    nullable, defaulting to 'pending' for NEW rows only.
--                    This branch had unpaid | paid | voided, NOT NULL.
--                    Re-adding it under a differently-named CHECK constraint
--                    would have left BOTH constraints live, and their
--                    intersection is only 'voided' — every payment write would
--                    have failed. Everything below now speaks #713's
--                    vocabulary: 'sent' is what this migration used to call
--                    'paid', and an entry is "not yet paid" when
--                    coalesce(payment_status,'pending') = 'pending'.
--   paid_by        — #713 is uuid REFERENCES user_profile(id). This branch had
--                    text holding a display name. The uuid wins; the human name
--                    still reaches the ledger through contractor_payment.entered_by.
--
-- The METHOD vocabularies happened to be the same set, so nothing changed there.
--
-- #713 also owns disbursement_batch's approve/close audit columns and the
-- widened status set (draft | approved | paid | closed | exported). None of
-- that is re-declared here.

-- What IS new: the links to the register and the 1099 ledger, and the void /
-- reissue lineage. These have no counterpart in #713.
ALTER TABLE public.disbursement_entry
  ADD COLUMN IF NOT EXISTS check_register_id    uuid REFERENCES public.check_register(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contractor_payment_id uuid REFERENCES public.contractor_payment(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voided_at            timestamptz,
  ADD COLUMN IF NOT EXISTS voided_reason        text,
  ADD COLUMN IF NOT EXISTS reissued_from_entry_id uuid REFERENCES public.disbursement_entry(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.disbursement_entry.check_register_id IS
  'The register row this payout wrote. The other half of the two-way link with '
  'check_register.disbursement_entry_id; voiding either side voids the other.';

-- One register row backs at most one payout entry, so a reissue can never point
-- two entries at the same check.
CREATE UNIQUE INDEX IF NOT EXISTS idx_disbursement_entry_register_once
  ON public.disbursement_entry(check_register_id) WHERE check_register_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_disbursement_entry_payment_status
  ON public.disbursement_entry(payment_status);
-- (idx_disbursement_entry_batch is not created here — #713 already indexes the
--  entry table for the run and staff-profile reads.)

-- ---------------------------------------------------------------------------
-- 2. check_register — the back-link
-- ---------------------------------------------------------------------------

ALTER TABLE public.check_register
  ADD COLUMN IF NOT EXISTS disbursement_entry_id uuid
    REFERENCES public.disbursement_entry(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.check_register.disbursement_entry_id IS
  'The payout-run entry that produced this row, when it came from the payout '
  'run rather than being hand-entered on /check-register. Voiding this row '
  'voids that entry, and vice versa.';

CREATE UNIQUE INDEX IF NOT EXISTS idx_check_register_entry_once
  ON public.check_register(disbursement_entry_id) WHERE disbursement_entry_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Small pure helpers — one place each for a mapping or a lookup
-- ---------------------------------------------------------------------------

-- Payout vocabulary -> check_register vocabulary.
CREATE OR REPLACE FUNCTION public.payout_register_method(p_method text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_method
           WHEN 'live_check'     THEN 'live_check'
           WHEN 'direct_deposit' THEN 'ach'
           WHEN 'zelle'          THEN 'zelle'
           WHEN 'cash'           THEN 'cash'
           ELSE 'other'
         END;
$$;

-- Payout vocabulary -> contractor_payment vocabulary (its CHECK constraint
-- allows ach/check/zelle/cash/other and has no 'live_check').
CREATE OR REPLACE FUNCTION public.payout_ledger_method(p_method text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_method
           WHEN 'live_check'     THEN 'check'
           WHEN 'direct_deposit' THEN 'ach'
           WHEN 'zelle'          THEN 'zelle'
           WHEN 'cash'           THEN 'cash'
           ELSE 'other'
         END;
$$;

-- An LLC by NAME, never a bare code: llc_sender.display_name is what the rest
-- of the app shows an operator, llc.name is the legal fallback. The code is
-- returned only when the LLC has no name anywhere, which is a data gap worth
-- seeing on the check rather than a blank memo.
CREATE OR REPLACE FUNCTION public.payout_llc_label(p_llc_id text)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(
           NULLIF(btrim(ls.display_name), ''),
           NULLIF(btrim(l.name), ''),
           p_llc_id)
    FROM (SELECT p_llc_id AS llc_id) k
    LEFT JOIN llc        l  ON l.llc_id  = k.llc_id
    LEFT JOIN llc_sender ls ON ls.llc_id = k.llc_id
   LIMIT 1;
$$;

-- The memo that lands on the check. Names the caregiver, the pay period as a
-- DATE RANGE (never "period 14" or a batch id), and the LLC by NAME.
CREATE OR REPLACE FUNCTION public.payout_check_memo(
  p_worker text, p_period_start date, p_period_end date, p_llc_id text, p_note text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT btrim(
    COALESCE(NULLIF(btrim(p_worker), ''), 'Unnamed worker')
    || ' — caregiver payout '
    || CASE
         WHEN p_period_start IS NULL OR p_period_end IS NULL THEN '(pay period not recorded)'
         ELSE to_char(p_period_start, 'MM/DD/YYYY') || '–' || to_char(p_period_end, 'MM/DD/YYYY')
       END
    || ' — ' || public.payout_llc_label(p_llc_id)
    || COALESCE(' — ' || NULLIF(btrim(p_note), ''), ''));
$$;

-- The bank account to draw on, when it is unambiguous. Fourteen of the fifteen
-- LLCs have exactly one account, so this resolves silently for almost every
-- payout; where it does not, the caller passes one explicitly and the payout
-- run warns rather than guessing.
CREATE OR REPLACE FUNCTION public.payout_default_bank_account(p_llc_id text)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  -- Only when it is UNAMBIGUOUS. Two accounts on an LLC means the operator
  -- picks; there is no "probably the first one" for money leaving a bank.
  -- (No min(uuid) aggregate exists in Postgres, hence the shape.)
  SELECT (SELECT ba.id FROM bank_account ba
           WHERE ba.llc_id = p_llc_id AND ba.active LIMIT 1)
   WHERE (SELECT count(*) FROM bank_account ba
           WHERE ba.llc_id = p_llc_id AND ba.active) = 1;
$$;

-- Who may run a payout: the pay-rate tier and nobody else — app_manager,
-- executive_director, office_manager, exactly canViewPayRates() in
-- src/lib/permissions.js. (office_manager is the seat that actually cuts the
-- checks.) The write functions below are SECURITY DEFINER because
-- check_register and contractor_payment are finance-only at the RLS layer while
-- the payout run is a payroll screen; this predicate is what keeps that from
-- being a hole.
--
-- Finance is deliberately NOT added here. These functions expose per-worker
-- rates and gross pay, which payRateVisibility.js keeps out of accounting's
-- reach on every other code path, and finance does not need this door: an
-- accounting seat voids the payment on /check-register and the trigger below
-- carries the void back to the payout entry.
CREATE OR REPLACE FUNCTION public.can_run_payout()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public._has_functional_role(ARRAY['app_manager','executive_director','office_manager']);
$$;

GRANT EXECUTE ON FUNCTION public.payout_register_method(text)   TO authenticated;
GRANT EXECUTE ON FUNCTION public.payout_ledger_method(text)     TO authenticated;
GRANT EXECUTE ON FUNCTION public.payout_llc_label(text)         TO authenticated;
GRANT EXECUTE ON FUNCTION public.payout_check_memo(text, date, date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.payout_default_bank_account(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_run_payout()               TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. mark_disbursement_entry_paid — the whole point of this migration
-- ---------------------------------------------------------------------------
--
-- One entry, one call, three writes in one transaction:
--   check_register     the outgoing payment (ALL methods, not just checks)
--   contractor_payment the 1099 ledger row, linked to that register row
--   disbursement_entry stamped paid and linked back to both
--
-- A worker with no linked vendor is NOT skipped and NO vendor is invented. The
-- payment is recorded with vendor_id null and the call returns a warning the
-- run surfaces: reconciliation will not match that one.

CREATE OR REPLACE FUNCTION public.mark_disbursement_entry_paid(
  p_entry_id          uuid,
  p_payment_method    text,
  p_payment_reference text DEFAULT NULL,
  p_paid_date         date DEFAULT NULL,
  p_bank_account_id   uuid DEFAULT NULL,
  p_category_id       uuid DEFAULT NULL,
  p_memo_note         text DEFAULT NULL,
  -- #713's vocabulary. 'sent' is what this function used to call 'paid'.
  p_payment_status    text DEFAULT 'sent'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_entry        disbursement_entry%ROWTYPE;
  v_batch        disbursement_batch%ROWTYPE;
  v_llc          text;
  v_facility_llc text;
  v_worker       text;
  v_amount       numeric;
  v_vendor_id    uuid;
  v_bank_id      uuid;
  v_category_id  uuid;
  v_paid_date    date;
  v_reference    text;
  v_memo         text;
  v_check_id     uuid;
  v_ledger_id    uuid;
  v_alloc        jsonb;
  v_actor        text;
  v_warnings     jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to record payouts';
  END IF;

  IF p_payment_method IS NULL
     OR p_payment_method NOT IN ('live_check','direct_deposit','zelle','cash','other') THEN
    RAISE EXCEPTION 'Unknown payment method %', COALESCE(p_payment_method, '(null)');
  END IF;

  -- Must satisfy #713's disbursement_entry_payment_status_chk. 'pending' is not
  -- a payment, and 'voided' is reached by voiding, never by marking paid.
  IF COALESCE(p_payment_status, 'sent') NOT IN ('sent','cleared','returned') THEN
    RAISE EXCEPTION 'Unknown payment status %', COALESCE(p_payment_status, '(null)');
  END IF;

  SELECT * INTO v_entry FROM disbursement_entry WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Disbursement entry % not found', p_entry_id;
  END IF;

  -- A voided row is never edited back to life. Reissue writes a new pair.
  IF v_entry.payment_status = 'voided' THEN
    RAISE EXCEPTION 'This payout was voided. Reissue it instead of re-marking the voided row.';
  END IF;
  -- NULL means a row that predates #713's column, which is "never paid" — the
  -- same as 'pending'. Anything else has already been actioned.
  IF COALESCE(v_entry.payment_status, 'pending') <> 'pending' THEN
    RAISE EXCEPTION 'This payout is already marked %. Void or reissue it first.', v_entry.payment_status;
  END IF;

  SELECT * INTO v_batch FROM disbursement_batch WHERE id = v_entry.batch_id;

  -- LLC: the entry's own, else the batch's, else derived from the facility.
  -- check_register.llc_id is NOT NULL and the LLC is what makes the payment
  -- attributable to a 1099 issuer, so a payout with no LLC anywhere is a hard
  -- stop, not a silent 'UNASSIGNED'.
  SELECT f.llc_id INTO v_facility_llc FROM facility f WHERE f.id = v_entry.facility_id;
  v_llc := COALESCE(v_entry.llc_id, v_batch.llc_id, v_facility_llc);
  IF v_llc IS NULL THEN
    RAISE EXCEPTION 'No paying LLC on this payout (entry, batch and facility are all blank) — cannot record the payment';
  END IF;

  -- NET, never gross. All 3,743 existing entries carry a positive net, and a
  -- net of zero means the payout was fully consumed by a loan deduction or an
  -- adjustment — that is a payment of nothing, not a reason to fall back to
  -- gross and cut a check for money the worker is not owed.
  v_amount := v_entry.net_disbursement;
  IF COALESCE(v_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Net payout is % — there is nothing to pay', COALESCE(v_amount, 0);
  END IF;

  -- The entry's own name snapshot first, so a payout still names its worker
  -- when the staff row was renamed or removed after the batch was generated.
  v_worker := NULLIF(btrim(v_entry.staff_name), '');
  IF v_worker IS NULL THEN
    SELECT NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')
      INTO v_worker FROM staff s WHERE s.id = v_entry.staff_id;
  END IF;

  -- Payee. Every active caregiver already has a vendor row (vendor.staff_id),
  -- so this resolves with no new linking work — but when it does not, the
  -- payment is still recorded and the run says why it will not reconcile.
  SELECT v.id INTO v_vendor_id
    FROM vendor v
   WHERE v.staff_id = v_entry.staff_id
   ORDER BY (COALESCE(v.is_active, v.active, true)) DESC, v.created_at
   LIMIT 1;
  IF v_vendor_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      'no vendor record — reconciliation will not match this one'::text);
  END IF;

  -- Bank account: explicit wins; otherwise the LLC's single active account.
  v_bank_id := COALESCE(p_bank_account_id, public.payout_default_bank_account(v_llc));
  IF p_bank_account_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM bank_account ba
                      WHERE ba.id = p_bank_account_id AND ba.llc_id = v_llc) THEN
    RAISE EXCEPTION 'That bank account does not belong to %', public.payout_llc_label(v_llc);
  END IF;
  IF v_bank_id IS NULL THEN
    v_warnings := v_warnings || to_jsonb(
      ('no bank account resolved for ' || public.payout_llc_label(v_llc)
       || ' — reconciliation will not match this one')::text);
  END IF;

  -- Coding: 320 Contract Labor is what all 45 existing contractor checks use.
  v_category_id := COALESCE(
    p_category_id,
    (SELECT ec.id FROM expense_category ec
      WHERE ec.code = '320' AND COALESCE(ec.active, true) LIMIT 1));

  v_paid_date := COALESCE(
    p_paid_date,
    (SELECT pp.pay_date FROM pay_period pp
      WHERE pp.period_start = v_batch.period_start
        AND pp.period_end   = v_batch.period_end
      LIMIT 1),
    (now() AT TIME ZONE 'America/Los_Angeles')::date);

  -- The reference is free text and is NEVER validated as numeric: an ACH trace
  -- and a Zelle confirmation are both legitimate. A live check always has a
  -- number, so that one is required; cash and "other" often genuinely have no
  -- reference, and check_register.check_number is NOT NULL, so those get an
  -- obviously-synthetic placeholder rather than a fabricated check number.
  v_reference := NULLIF(btrim(COALESCE(p_payment_reference, '')), '');
  IF v_reference IS NULL AND p_payment_method = 'live_check' THEN
    RAISE EXCEPTION 'A live check needs its check number';
  END IF;
  IF v_reference IS NULL THEN
    v_reference := 'NOREF-' || left(replace(v_entry.id::text, '-', ''), 8);
    v_warnings := v_warnings || to_jsonb(
      'no payment reference given — recorded as a placeholder'::text);
  END IF;

  -- Same hard block /check-register enforces in the UI: a CHECK NUMBER is unique
  -- per bank account. Two identical $6,000 checks were once recorded 29 seconds
  -- apart with nothing warning, and a payout run is exactly where a double-click
  -- or a re-typed check number would do it again. The same number on a
  -- DIFFERENT account is untouched, and a voided row frees its number.
  --
  -- LIVE CHECKS ONLY, deliberately. One ACH batch trace legitimately covers
  -- every worker in the direct-deposit group, which is exactly how the payout
  -- run pays them — one action, one trace, N register rows. Applying the guard
  -- to ACH would make the second worker in every batch fail. (The register bears
  -- this out: all 39 ACH rows and the 1 Zelle row have distinct references
  -- because each was hand-entered, while live_check already carries 54 rows
  -- sharing a number with another — a real duplicate problem, on checks.)
  IF p_payment_method = 'live_check' AND v_bank_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM check_register cr
        WHERE cr.bank_account_id = v_bank_id
          AND btrim(cr.check_number) = v_reference
          AND cr.status <> 'void') THEN
    RAISE EXCEPTION 'Check number % is already recorded on that bank account. Void the existing entry first, or use a different number.', v_reference;
  END IF;

  v_memo := public.payout_check_memo(
    v_worker, v_batch.period_start, v_batch.period_end, v_llc, p_memo_note);

  SELECT COALESCE(NULLIF(btrim(up.display_name), ''), up.email)
    INTO v_actor FROM user_profile up WHERE up.id = auth.uid();

  -- The allocation grid the check register and the clear-time auto-coder both
  -- read. One line: this facility, contract labour, the whole amount.
  IF v_entry.facility_id IS NOT NULL AND v_category_id IS NOT NULL THEN
    v_alloc := jsonb_build_array(jsonb_build_object(
      'facility_id',         v_entry.facility_id,
      'expense_category_id', v_category_id,
      'resident_id',         NULL,
      'amount',              v_amount,
      'notes',               ''));
  END IF;

  INSERT INTO check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, status, method, allocations, check_type, disbursement_entry_id, created_by_user_id)
  VALUES
    (v_reference, v_bank_id, v_llc, v_vendor_id, v_category_id, v_amount, v_paid_date,
     v_memo, 'outstanding', public.payout_register_method(p_payment_method), v_alloc,
     'contractor', v_entry.id, auth.uid())
  RETURNING id INTO v_check_id;

  -- The 1099 ledger row. Without it the money left the bank and never reached a
  -- 1099 — contractor_payment is what get_staff_1099_totals() reads.
  INSERT INTO contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
     method, reference, bank_account_id, days, rate, gross, adjustments_total,
     net_amount, payment_type, taxable_1099, check_register_id, status, source,
     notes, entered_by)
  VALUES
    (v_entry.staff_id, v_vendor_id, v_llc, v_entry.facility_id,
     v_batch.period_start, v_batch.period_end, v_paid_date,
     public.payout_ledger_method(p_payment_method), v_reference, v_bank_id,
     v_entry.days_worked, v_entry.rate, v_entry.gross_disbursement,
     COALESCE(v_entry.adjustments_total, 0), v_amount, 'contractor_payout', true,
     v_check_id, 'recorded', 'batch', v_memo, COALESCE(v_actor, 'payout run'))
  RETURNING id INTO v_ledger_id;

  UPDATE disbursement_entry
     SET payment_status        = COALESCE(p_payment_status, 'sent'),
         paid_date             = v_paid_date,
         payment_method        = p_payment_method,
         payment_reference     = v_reference,
         paid_at               = now(),
         -- #713's paid_by is uuid REFERENCES user_profile(id). The human-readable
         -- actor still reaches the ledger via contractor_payment.entered_by below.
         paid_by               = auth.uid(),
         payment_note          = NULLIF(btrim(COALESCE(p_memo_note, '')), ''),
         check_register_id     = v_check_id,
         contractor_payment_id = v_ledger_id
   WHERE id = v_entry.id;

  RETURN jsonb_build_object(
    'ok', true,
    'entry_id', v_entry.id,
    -- The run pays a group in one call, so a warning has to say WHO it is about.
    'worker', v_worker,
    'payment_status', COALESCE(p_payment_status, 'sent'),
    'check_register_id', v_check_id,
    'contractor_payment_id', v_ledger_id,
    'check_number', v_reference,
    'method', public.payout_register_method(p_payment_method),
    'llc_id', v_llc,
    'llc_name', public.payout_llc_label(v_llc),
    'vendor_id', v_vendor_id,
    'bank_account_id', v_bank_id,
    'amount', v_amount,
    'paid_date', v_paid_date,
    'memo', v_memo,
    'warnings', v_warnings);
END;
$function$;

COMMENT ON FUNCTION public.mark_disbursement_entry_paid(uuid, text, text, date, uuid, uuid, text, text) IS
  'Marks one payout-run entry paid and writes the matching check_register row '
  '(every method, not just checks) plus its contractor_payment ledger row, all '
  'in one transaction and two-way linked. Returns warnings — notably "no vendor '
  'record — reconciliation will not match this one" — rather than skipping the '
  'payment or inventing a vendor. Never touches matched_bank_transaction_id.';

GRANT EXECUTE ON FUNCTION public.mark_disbursement_entry_paid(uuid, text, text, date, uuid, uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. The two-way void cascade
-- ---------------------------------------------------------------------------
-- Each trigger writes the OTHER side only when that side is not already voided,
-- so the pair settles after one hop instead of ping-ponging. Both are SECURITY
-- DEFINER: a payroll seat voiding a payout must be able to void the finance-only
-- register row, and a finance seat voiding a check must be able to void the
-- payroll-side entry.

CREATE OR REPLACE FUNCTION public.tg_check_register_void_cascade()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.status = 'void' AND COALESCE(OLD.status, '') <> 'void'
     AND NEW.disbursement_entry_id IS NOT NULL THEN

    UPDATE disbursement_entry
       SET payment_status = 'voided',
           voided_at      = COALESCE(NEW.voided_at, now()),
           voided_reason  = COALESCE(NEW.voided_reason, voided_reason)
     WHERE id = NEW.disbursement_entry_id
       AND payment_status <> 'voided';

    UPDATE contractor_payment
       SET status = 'voided',
           notes  = btrim(COALESCE(notes, '') || ' — VOIDED: '
                          || COALESCE(NEW.voided_reason, 'no reason given'))
     WHERE check_register_id = NEW.id
       AND status <> 'voided';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_check_register_void_cascade ON public.check_register;
CREATE TRIGGER trg_check_register_void_cascade
  AFTER UPDATE OF status ON public.check_register
  FOR EACH ROW EXECUTE FUNCTION public.tg_check_register_void_cascade();

CREATE OR REPLACE FUNCTION public.tg_disbursement_entry_void_cascade()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.payment_status = 'voided' AND COALESCE(OLD.payment_status, '') <> 'voided'
     AND NEW.check_register_id IS NOT NULL THEN

    UPDATE check_register
       SET status        = 'void',
           voided_at     = COALESCE(NEW.voided_at, now()),
           voided_reason = COALESCE(NEW.voided_reason, voided_reason)
     WHERE id = NEW.check_register_id
       AND status <> 'void';

    UPDATE contractor_payment
       SET status = 'voided',
           notes  = btrim(COALESCE(notes, '') || ' — VOIDED: '
                          || COALESCE(NEW.voided_reason, 'no reason given'))
     WHERE check_register_id = NEW.check_register_id
       AND status <> 'voided';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_disbursement_entry_void_cascade ON public.disbursement_entry;
CREATE TRIGGER trg_disbursement_entry_void_cascade
  AFTER UPDATE OF payment_status ON public.disbursement_entry
  FOR EACH ROW EXECUTE FUNCTION public.tg_disbursement_entry_void_cascade();

-- ---------------------------------------------------------------------------
-- 6. void_disbursement_payment — the payout run's void button
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.void_disbursement_payment(
  p_entry_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_entry disbursement_entry%ROWTYPE;
  v_reason text;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to void payouts';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A void needs a reason';
  END IF;

  SELECT * INTO v_entry FROM disbursement_entry WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Disbursement entry % not found', p_entry_id;
  END IF;
  IF v_entry.payment_status = 'voided' THEN
    RAISE EXCEPTION 'This payout is already voided';
  END IF;
  IF COALESCE(v_entry.payment_status, 'pending') = 'pending' THEN
    RAISE EXCEPTION 'This payout was never marked paid, so there is nothing to void';
  END IF;

  -- The trigger carries the void across to the register row and the ledger row.
  UPDATE disbursement_entry
     SET payment_status = 'voided', voided_at = now(), voided_reason = v_reason
   WHERE id = v_entry.id;

  RETURN jsonb_build_object(
    'ok', true, 'entry_id', v_entry.id,
    'check_register_id', v_entry.check_register_id, 'reason', v_reason);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.void_disbursement_payment(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. reissue_disbursement_payment — void both, write a NEW pair
-- ---------------------------------------------------------------------------
-- The voided entry keeps its history; the reissue is a fresh entry that points
-- back at it through reissued_from_entry_id. Nothing is edited back to life,
-- and v_payout_summary sees exactly one live row for the period because the
-- voided one drops out.

CREATE OR REPLACE FUNCTION public.reissue_disbursement_payment(
  p_entry_id          uuid,
  p_reason            text,
  p_payment_method    text,
  p_payment_reference text DEFAULT NULL,
  p_paid_date         date DEFAULT NULL,
  p_bank_account_id   uuid DEFAULT NULL,
  p_category_id       uuid DEFAULT NULL,
  p_memo_note         text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_old      disbursement_entry%ROWTYPE;
  v_new_id   uuid;
  v_result   jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to reissue payouts';
  END IF;

  SELECT * INTO v_old FROM disbursement_entry WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Disbursement entry % not found', p_entry_id;
  END IF;
  IF COALESCE(v_old.payment_status, 'pending') IN ('pending','voided') THEN
    RAISE EXCEPTION 'Only a paid payout can be reissued (this one is %)',
      COALESCE(v_old.payment_status, 'pending');
  END IF;

  PERFORM public.void_disbursement_payment(p_entry_id, p_reason);

  INSERT INTO disbursement_entry
    (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate,
     days_worked, gross_disbursement, adjustments_total, net_disbursement,
     payout_class, reissued_from_entry_id)
  VALUES
    (v_old.batch_id, v_old.staff_id, v_old.facility_id, v_old.llc_id, v_old.staff_name,
     v_old.pay_basis, v_old.rate, v_old.days_worked, v_old.gross_disbursement,
     v_old.adjustments_total, v_old.net_disbursement, v_old.payout_class, v_old.id)
  RETURNING id INTO v_new_id;

  v_result := public.mark_disbursement_entry_paid(
    v_new_id, p_payment_method, p_payment_reference, p_paid_date,
    p_bank_account_id, p_category_id, p_memo_note);

  RETURN v_result
      || jsonb_build_object('reissued_from_entry_id', v_old.id,
                            'voided_check_register_id', v_old.check_register_id);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.reissue_disbursement_payment(uuid, text, text, text, date, uuid, uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. get_payout_run_entries — REPLACES #713's reader, same signature
-- ---------------------------------------------------------------------------
-- This branch originally declared get_payout_run_entries(date, date). #713
-- already ships get_payout_run_entries(uuid), and CREATE OR REPLACE with a
-- DIFFERENT argument list makes an OVERLOAD, not a replacement — PostgREST
-- would then have had two same-named functions to choose between. So this is a
-- true in-place replacement of #713's (uuid) version instead.
--
-- Every one of #713's 22 output columns is preserved by name, type and
-- POSITION, because PayoutRunDetail.jsx already reads them. The register,
-- void-lineage and bank-account columns are appended after them.
--
-- It becomes SECURITY DEFINER, which #713's was not: half of what the run now
-- shows (the check_register row) lives behind finance-only RLS, and the payroll
-- seat reading this screen is deliberately NOT in the finance tier. The
-- can_run_payout() gate inside is what replaces the RLS that SECURITY DEFINER
-- bypasses, so the door is not wider than the page.

CREATE OR REPLACE FUNCTION public.get_payout_run_entries(p_batch_id uuid)
RETURNS TABLE (
  -- ── #713's columns, unchanged and in order ────────────────────────────────
  entry_id           uuid,
  staff_id           uuid,
  staff_name         text,
  facility_name      text,
  llc_id             text,
  llc_name           text,
  pay_basis          text,
  rate               numeric,
  days_worked        numeric,
  gross_disbursement numeric,
  adjustments_total  numeric,
  net_disbursement   numeric,
  default_method     text,
  payment_method     text,
  paid_date          date,
  payment_reference  text,
  payment_status     text,
  payment_note       text,
  paid_at            timestamptz,
  paid_by_name       text,
  vendor_id          uuid,
  vendor_name        text,
  -- ── added by this migration ───────────────────────────────────────────────
  facility_id            uuid,
  voided_at              timestamptz,
  voided_reason          text,
  reissued_from_entry_id uuid,
  check_register_id      uuid,
  check_number           text,
  check_status           text,
  contractor_payment_id  uuid,
  bank_account_id        uuid,
  bank_account_label     text,
  bank_accounts          jsonb
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to view the payout run';
  END IF;

  RETURN QUERY
  SELECT
    de.id, de.staff_id,
    COALESCE(NULLIF(btrim(de.staff_name), ''),
             NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')),
    f.name,
    de.llc_id, COALESCE(l.name, de.llc_id),
    de.pay_basis, de.rate, de.days_worked,
    de.gross_disbursement, de.adjustments_total, de.net_disbursement,
    s.payment_method,
    de.payment_method, de.paid_date, de.payment_reference,
    COALESCE(de.payment_status, 'pending'), de.payment_note, de.paid_at,
    NULLIF(btrim(COALESCE(up.first_name,'') || ' ' || COALESCE(up.last_name,'')), ''),
    v.id, COALESCE(NULLIF(btrim(v.display_name), ''), v.legal_name, v.name),
    de.facility_id,
    de.voided_at, de.voided_reason, de.reissued_from_entry_id,
    de.check_register_id, cr.check_number, cr.status,
    de.contractor_payment_id,
    ba.id, ba.account_name || COALESCE(' ••' || ba.last_four, ''),
    -- Every active account on the paying LLC, so the run can offer a picker
    -- where payout_default_bank_account() found more than one and refused to
    -- guess. The payout still records without an account, it just carries the
    -- warning.
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'id',    ba2.id,
              'label', ba2.account_name || COALESCE(' ••' || ba2.last_four, ''))
            ORDER BY ba2.account_name), '[]'::jsonb)
       FROM bank_account ba2
      WHERE ba2.llc_id = COALESCE(de.llc_id, db.llc_id, f.llc_id) AND ba2.active)
  FROM disbursement_entry de
  JOIN disbursement_batch db ON db.id = de.batch_id
  LEFT JOIN staff s         ON s.id = de.staff_id
  LEFT JOIN facility f      ON f.id = de.facility_id
  LEFT JOIN llc l           ON l.llc_id = de.llc_id
  LEFT JOIN user_profile up ON up.id = de.paid_by
  LEFT JOIN check_register cr ON cr.id = de.check_register_id
  LEFT JOIN LATERAL (
    SELECT vv.* FROM vendor vv
     WHERE vv.staff_id = de.staff_id
     ORDER BY (COALESCE(vv.is_active, vv.active, true)) DESC, vv.created_at
     LIMIT 1) v ON true
  LEFT JOIN bank_account ba
         ON ba.id = public.payout_default_bank_account(COALESCE(de.llc_id, db.llc_id, f.llc_id))
  WHERE de.batch_id = p_batch_id
  ORDER BY 3;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_payout_run_entries(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. v_payout_summary — a voided payout is not a payout
-- ---------------------------------------------------------------------------
-- Reproduced from revision 3 (20260824140300) with ONE change: the disb CTE now
-- excludes payment_status = 'voided'. Without it, a reissue double-counts the
-- period on the year-end summary, because the reissue writes a second entry.
-- Rows that predate this work carry payment_status NULL (they predate #713's
-- column entirely) or 'pending' — never 'voided' — so every historical number
-- is byte-identical.

CREATE OR REPLACE VIEW public.v_payout_summary
WITH (security_invoker = on) AS
WITH cash AS (
  SELECT pa.recipient_name,
         pa.payout_type,
         pa.payout_class,
         EXTRACT(YEAR FROM p.payment_date)::int AS calendar_year,
         pa.amount,
         'payment'::text AS source
    FROM public.payment_allocation pa
    JOIN public.accounting_payment p ON p.id = pa.payment_id
   WHERE COALESCE(p.is_soft_deleted, false) = false
     AND COALESCE(p.cash_not_deposited, false) = true
     AND p.payment_date IS NOT NULL
),
cash_pni AS (
  SELECT pa.recipient_name,
         pa.payout_type,
         pa.payout_class,
         EXTRACT(YEAR FROM t.transaction_date)::int AS calendar_year,
         pa.amount,
         'pni'::text AS source
    FROM public.payment_allocation pa
    JOIN public.pni_transaction t ON t.id = pa.pni_transaction_id
   WHERE COALESCE(t.cash_not_deposited, false) = true
     AND t.txn_type = 'deposit'
     AND t.voided_at IS NULL
     AND t.deleted_at IS NULL
     AND t.written_off_at IS NULL
     AND t.transaction_date IS NOT NULL
),
disb AS (
  SELECT COALESCE(
           NULLIF(btrim(de.staff_name), ''),
           NULLIF(btrim(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')), '')
         ) AS recipient_name,
         COALESCE(s.default_payout_type, '1099') AS payout_type,
         COALESCE(de.payout_class, 'A') AS payout_class,
         EXTRACT(YEAR FROM COALESCE(pp.pay_date, db.period_end + 7))::int AS calendar_year,
         de.net_disbursement AS amount,
         'disbursement'::text AS source
    FROM public.disbursement_entry de
    JOIN public.disbursement_batch db ON db.id = de.batch_id
    LEFT JOIN public.pay_period pp
           ON pp.period_start = db.period_start
          AND pp.period_end   = db.period_end
    LEFT JOIN public.staff s ON s.id = de.staff_id
   WHERE COALESCE(db.status, '') <> 'draft'
     AND db.period_end IS NOT NULL
     AND COALESCE(de.payment_status, 'pending') <> 'voided'
)
SELECT u.recipient_name,
       u.payout_type,
       u.payout_class,
       u.calendar_year,
       count(*)::bigint          AS payout_count,
       round(sum(u.amount), 2)   AS total_amount,
       u.source
  FROM (SELECT * FROM cash
        UNION ALL SELECT * FROM cash_pni
        UNION ALL SELECT * FROM disb) u
 WHERE u.recipient_name IS NOT NULL
 GROUP BY u.recipient_name, u.payout_type, u.payout_class, u.calendar_year, u.source;

GRANT SELECT ON public.v_payout_summary TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. The two payout paths become one
-- ---------------------------------------------------------------------------
-- #713 shipped the payout-run STATE MACHINE (draft → approved → paid → closed)
-- and payout_run_mark_paid(), which stamped the payment fields and settled the
-- timecards. This branch shipped mark_disbursement_entry_paid(), which writes
-- the check_register row and the contractor_payment ledger row.
--
-- Running both would mean two ways to mark a worker paid, only one of which
-- reaches the bank register. So payout_run_mark_paid is replaced here to call
-- mark_disbursement_entry_paid for each entry: the state machine, the timecard
-- settlement, the register write and the 1099 ledger write all become one
-- operation with one approval behind it.
--
-- ⚠️ THE SIGNATURE GAINS TWO ARGUMENTS, so the old one is DROPPED explicitly.
-- CREATE OR REPLACE with a different argument list makes an OVERLOAD, and two
-- same-named functions would leave PostgREST picking one at random.

DROP FUNCTION IF EXISTS public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text);

CREATE OR REPLACE FUNCTION public.payout_run_mark_paid(
  p_batch_id        uuid,
  p_entry_ids       uuid[],
  p_method          text,
  p_paid_date       date,
  p_reference       text DEFAULT NULL,
  p_payment_status  text DEFAULT 'sent',
  p_note            text DEFAULT NULL,
  -- New: the run can name the account the money left, and the expense code it
  -- lands under. Both fall back to what mark_disbursement_entry_paid resolves.
  p_bank_account_id uuid DEFAULT NULL,
  p_category_id     uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
declare
  b record; rec record;
  v_entries int := 0; v_timecards int := 0; v_n int;
  v_remaining int;
  v_one jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_checks jsonb := '[]'::jsonb;
begin
  perform public.assert_payout_run_access();

  select * into b from disbursement_batch where id = p_batch_id;
  if not found then raise exception 'Payout run not found'; end if;

  -- Amounts must be locked before money moves. Draft cannot be paid; closed is
  -- settled and cannot be reopened here. A run already at 'paid' still accepts
  -- payments, because a run is paid one worker (or one group) at a time and the
  -- last one to be entered is what tips it over.
  if public.payout_run_next_state(b.status) is distinct from 'paid' and b.status <> 'paid' then
    raise exception 'This payout run is %, so payments cannot be recorded against it — approve it first', b.status;
  end if;

  if p_entry_ids is null or array_length(p_entry_ids, 1) is null then
    raise exception 'No workers were selected to mark paid';
  end if;
  if p_method is null then
    raise exception 'A payment method is required';
  end if;
  if p_paid_date is null then
    raise exception 'A paid date is required';
  end if;

  -- Refuse the whole call if any entry belongs to another run, rather than
  -- silently paying a subset.
  select count(*) into v_n
  from disbursement_entry e
  where e.id = any(p_entry_ids) and e.batch_id = p_batch_id;
  if v_n <> array_length(p_entry_ids, 1) then
    raise exception 'Some selected entries do not belong to this payout run';
  end if;

  for rec in
    select e.id, e.staff_id, e.facility_id
    from disbursement_entry e
    where e.id = any(p_entry_ids) and e.batch_id = p_batch_id
    order by e.id
  loop
    -- THE PAYMENT. This is what stamps the entry AND writes the register row
    -- and the 1099 ledger row, in this same transaction. If it raises — an
    -- already-paid entry, a duplicate check number, a missing LLC — the whole
    -- call rolls back and nobody is half-paid.
    v_one := public.mark_disbursement_entry_paid(
      rec.id, p_method, p_reference, p_paid_date,
      p_bank_account_id, p_category_id, p_note, coalesce(p_payment_status, 'sent'));

    v_entries := v_entries + 1;
    v_checks := v_checks || jsonb_build_object(
      'entry_id', rec.id,
      'check_register_id', v_one->>'check_register_id',
      'contractor_payment_id', v_one->>'contractor_payment_id',
      'reference', v_one->>'check_number');

    -- Warnings are per worker and must name them, or "no vendor record" is
    -- useless on a 30-person direct-deposit batch.
    if jsonb_array_length(coalesce(v_one->'warnings', '[]'::jsonb)) > 0 then
      v_warnings := v_warnings || jsonb_build_object(
        'entry_id', rec.id,
        'worker', v_one->>'worker',
        'warnings', v_one->'warnings');
    end if;

    -- An adjustment-only line has no facility and no days behind it, so there
    -- are no timecards to settle — the payment is still recorded above.
    if rec.facility_id is not null then
      update timecard t
         set status = 'paid', disbursement_batch_id = p_batch_id
       where t.staff_id  = rec.staff_id
         and t.facility_id = rec.facility_id
         and t.work_date between b.period_start and b.period_end
         and t.status = 'approved'
         and coalesce(t.is_time_off, false) = false
         and coalesce(t.pay_code, 'regular') = 'regular';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_timecards := v_timecards + v_n;
    end if;
  end loop;

  -- The run reaches 'paid' when no entry is still waiting on a payment. An
  -- entry counts as actioned once its payment_status is anything but 'pending'
  -- — 'voided' included, since a voided payment is a decision, not a backlog.
  select count(*) into v_remaining
  from disbursement_entry e
  where e.batch_id = p_batch_id
    and coalesce(e.payment_status, 'pending') = 'pending';

  if v_remaining = 0 and b.status <> 'paid' then
    update disbursement_batch set status = 'paid' where id = p_batch_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'batch_id', p_batch_id,
    'entries_paid', v_entries,
    'timecards_settled', v_timecards,
    'entries_awaiting_payment', v_remaining,
    'status', case when v_remaining = 0 then 'paid' else b.status end,
    'payments', v_checks,
    'warnings', v_warnings);
end;
$function$;

COMMENT ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text, uuid, uuid) IS
  'Records payment for the selected workers on a payout run. One operation '
  'writes the entry payment fields, the check_register row, the '
  'contractor_payment 1099 ledger row, and settles the workers'' timecards to '
  'the batch. Returns per-worker warnings (notably "no vendor record") rather '
  'than skipping a payment. Never touches matched_bank_transaction_id.';

GRANT EXECUTE ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text, uuid, uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. One gate for the payout run
-- ---------------------------------------------------------------------------
-- #713 gated its payout_run_* writes on has_finance_access() — admin, the
-- accounting department, or a live finance grant. That was flagged as uncertain
-- in #713's own description, and it is the wrong tier here: these screens expose
-- per-worker pay RATES and gross pay, which payRateVisibility.js keeps out of
-- accounting's reach on every other code path.
--
-- can_run_payout() is the pay-rate tier (app_manager, executive_director,
-- office_manager) — the same tier PayrollAccessGuard and PAYROLL_PATHS already
-- apply to the page, so the RPC door is exactly as wide as the screen.
--
-- Accounting does not lose the ability to undo a payment: they void the row on
-- /check-register and the trigger in section 5 carries the void back to the
-- payout entry and the 1099 ledger.
CREATE OR REPLACE FUNCTION public.assert_payout_run_access()
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $function$
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to change payout runs'
      using errcode = '42501';
  end if;
end;
$function$;

NOTIFY pgrst, 'reload schema';
