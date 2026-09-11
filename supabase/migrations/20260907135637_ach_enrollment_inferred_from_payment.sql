-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.tg_contractor_payment_infer_ach_enrollment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $infer$
DECLARE
  e        staff_llc_ach_enrollment%ROWTYPE;
  v_found  boolean;
  v_note   text;
BEGIN
  IF NEW.method IS DISTINCT FROM 'ach'
     OR NEW.status IS DISTINCT FROM 'recorded'
     OR NEW.staff_id IS NULL
     OR NEW.llc_id IS NULL
     OR COALESCE(NEW.source, 'manual') NOT IN ('payments_ui', 'batch') THEN
    RETURN NEW;
  END IF;

  BEGIN
    SELECT * INTO e
      FROM staff_llc_ach_enrollment
     WHERE staff_id = NEW.staff_id AND llc_id = NEW.llc_id
     FOR UPDATE;
    v_found := FOUND;

    IF v_found AND e.status = 'active' THEN
      RETURN NEW;
    END IF;

    v_note := format(
      '[ach-inferred payment=%s prior=%s] Marked active on %s: ACH payment %s ($%s) went out to this worker from %s, so the payee is enrolled there.',
      NEW.id,
      COALESCE(e.status, 'none'),
      to_char(NEW.pay_date, 'MM/DD/YYYY'),
      COALESCE(NEW.reference, 'with no reference'),
      to_char(COALESCE(NEW.net_amount, 0), 'FM999999990.00'),
      public.payout_llc_label(NEW.llc_id));

    IF v_found THEN
      UPDATE staff_llc_ach_enrollment
         SET status      = 'active',
             approved_on = COALESCE(approved_on, NEW.pay_date),
             notes       = concat_ws(E'\n', NULLIF(btrim(COALESCE(notes, '')), ''), v_note),
             updated_at  = now()
       WHERE id = e.id;
    ELSE
      INSERT INTO staff_llc_ach_enrollment (staff_id, llc_id, status, approved_on, notes)
      VALUES (NEW.staff_id, NEW.llc_id, 'active', NEW.pay_date, v_note);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'tg_contractor_payment_infer_ach_enrollment: payment=% staff=% llc=% failed: %',
      NEW.id, NEW.staff_id, NEW.llc_id, SQLERRM;
  END;

  RETURN NEW;
END;
$infer$;

COMMENT ON FUNCTION public.tg_contractor_payment_infer_ach_enrollment() IS
  'AFTER INSERT on contractor_payment. A live ACH ledger row (source payments_ui or batch, status recorded) proves the worker is an ACH payee at the paying company: the staff_llc_ach_enrollment row for that (worker, company) is created or promoted to active, with approved_on = pay date and a note carrying the [ach-inferred payment=... prior=...] marker the void reads back. An already-active row is left untouched. Other companies are untouched. staff.payment_method is never written.';

DROP TRIGGER IF EXISTS trg_contractor_payment_infer_ach_enrollment ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_infer_ach_enrollment
  AFTER INSERT ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_infer_ach_enrollment();

CREATE OR REPLACE FUNCTION public.tg_contractor_payment_void_reverts_inferred_ach()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $revert$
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
               format('Payment %s was voided on %s; enrolment kept active - %s other ACH payment%s from %s stand%s behind it.',
                      COALESCE(NEW.reference, NEW.id::text),
                      to_char((now() AT TIME ZONE 'America/Los_Angeles')::date, 'MM/DD/YYYY'),
                      v_others, CASE WHEN v_others = 1 THEN '' ELSE 's' END, v_llc,
                      CASE WHEN v_others = 1 THEN 's' ELSE '' END)),
             updated_at = now()
       WHERE id = e.id;
      RETURN NEW;
    END IF;

    v_prior := substring(e.notes FROM
      '\[ach-inferred payment=' || NEW.id::text || ' prior=([a-z]+)\]');

    UPDATE staff_llc_ach_enrollment
       SET status      = CASE WHEN v_prior = 'pending' THEN 'pending' ELSE 'inactive' END,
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
$revert$;

COMMENT ON FUNCTION public.tg_contractor_payment_void_reverts_inferred_ach() IS
  'AFTER UPDATE OF status on contractor_payment. When an ACH ledger row is voided and the (worker, company) enrolment was inferred from THAT payment and no other live ACH payment from the company stands behind it, the enrolment goes back to pending (if it was pending) or inactive (if it did not exist), never deleted, so sync_ach_enrollment_to_task reopens the gap. Hand-entered enrolments carry no marker and are never touched.';

DROP TRIGGER IF EXISTS trg_contractor_payment_void_reverts_inferred_ach ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_void_reverts_inferred_ach
  AFTER UPDATE OF status ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_void_reverts_inferred_ach();

NOTIFY pgrst, 'reload schema';
