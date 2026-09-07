-- ============================================================================
-- An ACH payment IS the enrolment. Record it.
--
-- ── THE DEFECT ──────────────────────────────────────────────────────────────
-- Changing Method to ACH on the Record payment dialog applied to that payment
-- only. Nothing was written back, so the next payment to the same worker from
-- the same company defaulted to a live check again and the operator re-did it
-- every fortnight — and the ACH Setup Needed worklist kept listing people who
-- were already being paid by ACH.
--
-- Troy's rule: if we can pay this worker by ACH from this company's account,
-- they ARE enrolled at that company. staff_llc_ach_enrollment already models
-- exactly this, per worker per company (167 active, 33 pending on 2026-09-07).
-- This migration makes the ledger row the evidence: when a contractor_payment
-- is written with method 'ach', the (worker, paying company) enrolment is
-- created or promoted to 'active', stamped with approved_on and a note naming
-- the payment reference. For THAT company only. Nothing is written to staff.
--
-- ── WHY A TRIGGER, AND NOT A LINE INSIDE record_contractor_payment ─────────
-- Two functions write contractor_payment rows for live money:
-- record_contractor_payment (the Payments screen) and
-- mark_disbursement_entry_paid (the payout run, via payout_run_mark_paid).
-- Both are money functions this repo has already been burned by re-emitting
-- (see 20260904130000). A trigger on the table covers both writers with one
-- body, cannot drift between them, and touches neither. Both writers run the
-- insert inside the same transaction as the check-register row, so a dry run
-- (record_contractor_payment raises PAYUI and rolls the subtransaction back)
-- rolls this write back with it — a dry run still writes nothing.
--
-- ── WHAT COUNTS AS EVIDENCE ─────────────────────────────────────────────────
-- Only a live write: source 'payments_ui' or 'batch'. The backfill sources
-- ('check_register_backfill', 'disbursement_backfill', 'manual') describe money
-- that moved months ago, some of it before the enrolment table existed, and an
-- import of them must not mint 2026-08 enrolments from 2026-05 checks.
--
-- ── THE VOID (judgement call, stated) ───────────────────────────────────────
-- A void must not leave an inferred enrolment standing as proof. An ACH is
-- voided for two reasons: the amount was wrong (it will be re-recorded, which
-- re-infers), or the bank rejected it — which is precisely the case where the
-- inference was false. So: when the payment an enrolment was inferred from is
-- voided, and NO other live ACH payment from that company stands behind the
-- pair, the enrolment goes back to what it was — 'pending' if it was pending,
-- otherwise 'inactive'. It is NOT deleted: sync_ach_enrollment_to_task reacts
-- to an active→not-active UPDATE by reopening the ACH gap alert and its task,
-- and a DELETE would fire nothing and leave the alert resolved on a fact that
-- is no longer true. If another live ACH payment does stand behind the pair,
-- the enrolment stays active and the void is noted on it.
--
-- Rows an operator marked active by hand (no inference marker) are never
-- touched by a void.
--
-- ── check_ach_enrollment_gaps, read first ───────────────────────────────────
-- It lists (worker, company) pairs whose enrolment `status is distinct from
-- 'active'`, and when run with p_dry_run=false resolves any open ach_gap alert
-- no longer in that list. An inferred row is active because money reached the
-- worker by ACH from that company — the gap it closes IS closed, so the alert
-- it resolves is genuinely resolved. Its other reads are unaffected: known_last4
-- is max(account_last4) over the worker's rows and an inferred row carries NULL
-- there (max ignores it); submitted_somewhere is `status in ('pending','active')`
-- and an inferred active row is exactly that. Counts on the ACH Setup Needed
-- screen drop by the pairs this closes and by nothing else. The sync trigger's
-- resolution note reads "Payee approved at the bank on <approved_on>", where
-- approved_on is the pay date — the day the bank accepted the transfer.
--
-- ── WHAT THIS DOES NOT TOUCH ────────────────────────────────────────────────
-- staff.payment_method (the per-worker default is a different fact from the
-- per-company enrolment). record_contractor_payment, void_contractor_payment,
-- mark_disbursement_entry_paid, payout_run_mark_paid, payout_run_close,
-- get_period_loan_attachment, get_period_payout_preview: none re-emitted, none
-- patched. No billing object. No timesheet link, issuer, dispatch or day count.
--
-- ── VERIFIED AGAINST THE LIVE SCHEMA BEFORE COMMIT (read-only) ──────────────
-- Project ntkmjjfjlipdqxkykrtw, 2026-09-07. staff_llc_ach_enrollment has
-- UNIQUE (staff_id, llc_id) and CHECK status IN ('active','pending','inactive');
-- contractor_payment has method/status/source CHECKs with the values named
-- above and two existing AFTER triggers (stamp_timecards on INSERT,
-- release_timecards on UPDATE OF status), neither of which touches enrolment.
-- Neither function nor trigger created here existed. No write was issued.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. On a live ACH ledger row: the payee is enrolled at that company
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_contractor_payment_infer_ach_enrollment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  e        staff_llc_ach_enrollment%ROWTYPE;
  v_found  boolean;
  v_note   text;
BEGIN
  -- Only a live ACH that actually went out.
  IF NEW.method IS DISTINCT FROM 'ach'
     OR NEW.status IS DISTINCT FROM 'recorded'
     OR NEW.staff_id IS NULL
     OR NEW.llc_id IS NULL
     OR COALESCE(NEW.source, 'manual') NOT IN ('payments_ui', 'batch') THEN
    RETURN NEW;
  END IF;

  -- An enrolment write must never be the reason a payment fails to record.
  BEGIN
    SELECT * INTO e
      FROM staff_llc_ach_enrollment
     WHERE staff_id = NEW.staff_id AND llc_id = NEW.llc_id
     FOR UPDATE;
    v_found := FOUND;

    -- Already active: leave alone. Not a note, not a timestamp.
    IF v_found AND e.status = 'active' THEN
      RETURN NEW;
    END IF;

    -- The marker is what the void reads back. Keep its shape:
    --   [ach-inferred payment=<contractor_payment.id> prior=<pending|inactive|none>]
    v_note := format(
      '[ach-inferred payment=%s prior=%s] Marked active on %s: ACH payment %s ($%s) went out to this worker from %s, so the payee is enrolled there.',
      NEW.id,
      COALESCE(e.status, 'none'),
      to_char(NEW.pay_date, 'MM/DD/YYYY'),
      COALESCE(NEW.reference, 'with no reference'),
      to_char(COALESCE(NEW.net_amount, 0), 'FM999999990.00'),
      public.payout_llc_label(NEW.llc_id));

    IF v_found THEN
      -- Promote. approved_on is kept if the row already had one.
      UPDATE staff_llc_ach_enrollment
         SET status      = 'active',
             approved_on = COALESCE(approved_on, NEW.pay_date),
             notes       = concat_ws(E'\n', NULLIF(btrim(COALESCE(notes, '')), ''), v_note),
             updated_at  = now()
       WHERE id = e.id;
    ELSE
      -- Create, for THIS company only. No bank details are invented: last-4,
      -- bank name and payee name stay NULL until somebody records them.
      INSERT INTO staff_llc_ach_enrollment (staff_id, llc_id, status, approved_on, notes)
      VALUES (NEW.staff_id, NEW.llc_id, 'active', NEW.pay_date, v_note);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'tg_contractor_payment_infer_ach_enrollment: payment=% staff=% llc=% failed: %',
      NEW.id, NEW.staff_id, NEW.llc_id, SQLERRM;
  END;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.tg_contractor_payment_infer_ach_enrollment() IS
  'AFTER INSERT on contractor_payment. A live ACH ledger row (source payments_ui '
  'or batch, status recorded) proves the worker is an ACH payee at the paying '
  'company: the staff_llc_ach_enrollment row for that (worker, company) is '
  'created or promoted to active, with approved_on = pay date and a note '
  'carrying the [ach-inferred payment=… prior=…] marker the void reads back. '
  'An already-active row is left untouched. Other companies are untouched. '
  'staff.payment_method is never written.';

DROP TRIGGER IF EXISTS trg_contractor_payment_infer_ach_enrollment ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_infer_ach_enrollment
  AFTER INSERT ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_infer_ach_enrollment();


-- ---------------------------------------------------------------------------
-- 2. On a void: an inferred enrolment nothing else stands behind goes back
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_contractor_payment_void_reverts_inferred_ach()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  e         staff_llc_ach_enrollment%ROWTYPE;
  v_marker  text;
  v_prior   text;
  v_others  int;
  v_llc     text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'voided' OR COALESCE(OLD.status, '') = 'voided' THEN
    RETURN NEW;
  END IF;
  IF NEW.method IS DISTINCT FROM 'ach' OR NEW.staff_id IS NULL OR NEW.llc_id IS NULL THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_marker := '[ach-inferred payment=' || NEW.id::text || ' prior=';

    -- Only a row THIS payment inferred, and only while it is still active.
    -- A row an operator marked active by hand carries no marker and is never
    -- touched here.
    SELECT * INTO e
      FROM staff_llc_ach_enrollment
     WHERE staff_id = NEW.staff_id
       AND llc_id   = NEW.llc_id
       AND status   = 'active'
       AND position(v_marker IN COALESCE(notes, '')) > 0
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;

    v_llc := public.payout_llc_label(NEW.llc_id);

    -- Still unused? Another live ACH from this company to this worker is
    -- evidence in its own right, so the enrolment stands; the void is noted.
    SELECT count(*) INTO v_others
      FROM contractor_payment c
     WHERE c.staff_id = NEW.staff_id
       AND c.llc_id   = NEW.llc_id
       AND c.method   = 'ach'
       AND c.status  <> 'voided'
       AND c.id      <> NEW.id
       AND COALESCE(c.source, 'manual') IN ('payments_ui', 'batch');

    IF v_others > 0 THEN
      UPDATE staff_llc_ach_enrollment
         SET notes = concat_ws(E'\n', NULLIF(btrim(COALESCE(notes, '')), ''),
               format('Payment %s was voided on %s; enrolment kept active — %s other ACH payment%s from %s stand%s behind it.',
                      COALESCE(NEW.reference, NEW.id::text),
                      to_char((now() AT TIME ZONE 'America/Los_Angeles')::date, 'MM/DD/YYYY'),
                      v_others, CASE WHEN v_others = 1 THEN '' ELSE 's' END, v_llc,
                      CASE WHEN v_others = 1 THEN 's' ELSE '' END)),
             updated_at = now()
       WHERE id = e.id;
      RETURN NEW;
    END IF;

    -- What it was before the inference. 'none' means the row did not exist:
    -- it goes to 'inactive' rather than being deleted, so the alert sync sees
    -- an active→not-active update and reopens the gap (see the file header).
    v_prior := substring(e.notes FROM
      '\[ach-inferred payment=' || NEW.id::text || ' prior=([a-z]+)\]');

    UPDATE staff_llc_ach_enrollment
       SET status      = CASE WHEN v_prior = 'pending' THEN 'pending' ELSE 'inactive' END,
           -- Only the date the inference stamped is withdrawn.
           approved_on = CASE WHEN approved_on = NEW.pay_date THEN NULL ELSE approved_on END,
           notes       = concat_ws(E'\n', NULLIF(btrim(COALESCE(notes, '')), ''),
             format('Reverted on %s: ACH payment %s, which this enrolment was inferred from, was voided and no other ACH payment from %s stands behind it. Status back to %s.',
                    to_char((now() AT TIME ZONE 'America/Los_Angeles')::date, 'MM/DD/YYYY'),
                    COALESCE(NEW.reference, NEW.id::text), v_llc,
                    CASE WHEN v_prior = 'pending' THEN 'pending' ELSE 'inactive' END)),
           updated_at  = now()
     WHERE id = e.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'tg_contractor_payment_void_reverts_inferred_ach: payment=% staff=% llc=% failed: %',
      NEW.id, NEW.staff_id, NEW.llc_id, SQLERRM;
  END;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.tg_contractor_payment_void_reverts_inferred_ach() IS
  'AFTER UPDATE OF status on contractor_payment. When an ACH ledger row is '
  'voided and the (worker, company) enrolment was inferred from THAT payment '
  'and no other live ACH payment from the company stands behind it, the '
  'enrolment goes back to pending (if it was pending) or inactive (if it did '
  'not exist), never deleted, so sync_ach_enrollment_to_task reopens the gap. '
  'With another ACH payment behind it, the enrolment stays active and the void '
  'is noted. Hand-entered enrolments carry no marker and are never touched.';

DROP TRIGGER IF EXISTS trg_contractor_payment_void_reverts_inferred_ach ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_void_reverts_inferred_ach
  AFTER UPDATE OF status ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_void_reverts_inferred_ach();

NOTIFY pgrst, 'reload schema';
