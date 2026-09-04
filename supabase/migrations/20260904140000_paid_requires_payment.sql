-- ============================================================================
-- A timecard is paid because a payment says so — not because someone set a flag.
-- ============================================================================
-- On 2026-08-24, between 13:00 and 14:38, 401 timecards across 40 people were
-- bulk-marked 'paid' in about ninety minutes. No payment record was written
-- anywhere. Those people then vanished from every screen that shows what is
-- owed, because the payout preview counts only 'approved' days. One caregiver
-- went five weeks before speaking up.
--
-- That was possible because `timecard.status = 'paid'` is a flag with no
-- evidence requirement behind it. Any UPDATE could set it. Nothing checked that
-- money had moved. That single fact is the root of every reconciliation problem
-- in this system, and this migration removes it: from here on a timecard can
-- only reach 'paid' while pointing at the contractor_payment that settled it.
--
-- ── THE FOUR PIECES ─────────────────────────────────────────────────────────
--   1. timecard.contractor_payment_id      the evidence, as a real FK
--   2. two triggers on contractor_payment  stamp it on payment, release on void
--   3. one trigger on timecard             refuse 'paid' without evidence
--   4. check_unbacked_paid_timecards()     find the ones already in that state
--
-- ── WHAT IS DELIBERATELY *NOT* DONE: NO BACKFILL ────────────────────────────
-- Not one existing row is given a contractor_payment_id. There is no honest way
-- to: no contractor_payment row in the database records which timecards it
-- covered (covered_timecard_ids was added yesterday by #731 and is null on all
-- 4,007 existing rows), so any backfill would be a guess about which payment
-- covers which day. A guess here writes a false fact into the evidence column
-- and closes the very alert that should have been raised.
--
-- So every already-paid timecard stays visibly unbacked, and the detector in
-- section 7 turns them into the work queue. That queue is the deliverable, not
-- a defect to paper over — see the PR body for the first-run count, which is
-- considerably larger than the 158 rows the brief anticipated, and why.
--
-- ── THE TWO WRITERS ─────────────────────────────────────────────────────────
-- Two code paths flip timecards to 'paid', and the guard in section 4 would
-- break either one it did not account for:
--
--   record_contractor_payment()  Payments screen (#731). Records covered_
--                                timecard_ids on the payment, so the stamp
--                                trigger in section 3 backs its timecards
--                                exactly — and that function itself is NOT
--                                edited here.
--   payout_run_mark_paid()       Payout Runs (#713/#717). Settles timecards
--                                with its own set-based UPDATE and records no
--                                covered set, so it is re-emitted in section 5
--                                with the stamp added to that same statement.
--
-- Both voids — void_contractor_payment() and void_disbursement_payment() —
-- end at contractor_payment.status = 'voided', so the release trigger in
-- section 3 covers both without either function being edited.
--
-- ── NOTHING PROTECTED IS TOUCHED ────────────────────────────────────────────
-- generate_disbursement_batch is on the protected list and is NOT modified.
-- It still contains a p_mark_paid path that this migration's guard will now
-- refuse. That is raised in the PR body for its own recon + sign-off PR.
-- No billing function, no recurringBillingRun, no invoice code is touched.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The evidence column
-- ---------------------------------------------------------------------------
ALTER TABLE public.timecard
  ADD COLUMN IF NOT EXISTS contractor_payment_id uuid
    REFERENCES public.contractor_payment(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.timecard.contractor_payment_id IS
  'The contractor_payment that settled this day. A timecard cannot BECOME paid '
  'while this is null (trigger tg_timecard_paid_requires_payment). Null on a '
  'paid row means the money was never recorded — see '
  'check_unbacked_paid_timecards().';

CREATE INDEX IF NOT EXISTS idx_timecard_payment
  ON public.timecard(contractor_payment_id);

-- The work queue, as an index. Every read in this migration and on the
-- Payments screen's Unreconciled tab is this predicate.
CREATE INDEX IF NOT EXISTS idx_timecard_paid_unbacked
  ON public.timecard(staff_id, work_date)
  WHERE status = 'paid' AND contractor_payment_id IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Promotion gating for the alert bridge
-- ---------------------------------------------------------------------------
-- #730's promoter turns every open alert of an allow-listed type into a task in
-- somebody's duty list. The detector below finds a multi-year backlog on its
-- first run, and promoting all of it would bury one person under hundreds of
-- tasks in a single morning — which is how a duty list gets ignored permanently.
--
-- So the detector marks which of its alerts are worth a task. Defaults to true,
-- so every existing alert and every other detector is completely unaffected.
ALTER TABLE public.system_alert
  ADD COLUMN IF NOT EXISTS promotable boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.system_alert.promotable IS
  'False = show on the alerts screen but do NOT mint a task. Written by '
  'check_unbacked_paid_timecards for its warning-severity groups so a large '
  'backlog does not arrive as hundreds of tasks at once. Every other detector '
  'leaves it at the true default.';

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 3. The stamp, and the release
-- ---------------------------------------------------------------------------
-- These two triggers are why record_contractor_payment() and
-- void_contractor_payment() are NOT re-emitted in this migration. Both already
-- do the right thing; they simply did not know about a column that did not
-- exist yesterday. Driving the stamp off the payment row instead of editing the
-- functions means:
--
--   * no 400-line function is retyped, so it cannot drift from what #731
--     merged and was applied to production;
--   * any FUTURE writer that records covered_timecard_ids is backed
--     automatically, without another migration;
--   * the link comes from the payment's own explicit record of what it
--     covered, so it is never a guess.
--
-- ORDERING, which is what makes this work: record_contractor_payment INSERTs
-- the payment (carrying covered_timecard_ids) BEFORE it flips those timecards
-- to 'paid'. So this trigger stamps them while they are still 'approved' — a
-- transition the guard in section 4 does not police — and the function's own
-- UPDATE then finds them already backed and passes.
CREATE OR REPLACE FUNCTION public.tg_contractor_payment_stamp_timecards()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.covered_timecard_ids IS NOT NULL
     AND array_length(NEW.covered_timecard_ids, 1) > 0
     AND NEW.status <> 'voided' THEN
    UPDATE timecard
       SET contractor_payment_id = NEW.id
     WHERE id = ANY(NEW.covered_timecard_ids)
       AND contractor_payment_id IS DISTINCT FROM NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.tg_contractor_payment_stamp_timecards() IS
  'Backs the timecards a payment says it covered, from the payment''s own '
  'covered_timecard_ids. Fires before those rows are flipped to paid, which is '
  'what lets record_contractor_payment settle them without being modified.';

DROP TRIGGER IF EXISTS trg_contractor_payment_stamp_timecards ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_stamp_timecards
  AFTER INSERT OR UPDATE OF covered_timecard_ids ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_stamp_timecards();

-- The release. EVERY void path in this system ends here — void_contractor_
-- payment() sets the ledger row voided directly, and void_disbursement_payment()
-- reaches it through tg_disbursement_entry_void_cascade — so one trigger on the
-- ledger covers both without either function being edited.
--
-- The days are left at 'paid' and merely stripped of their backing, rather than
-- reverted to 'approved'. That is deliberate: a voided payment means the money
-- did not move, so those days ARE unreconciled, and the honest place for them is
-- the work queue in section 7, not silently back in the payable pile.
-- void_contractor_payment() reverts its own covered set to 'approved' a moment
-- later anyway, and still counts those rows correctly because this trigger does
-- not touch status.
CREATE OR REPLACE FUNCTION public.tg_contractor_payment_release_timecards()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.status = 'voided' AND COALESCE(OLD.status, '') <> 'voided' THEN
    UPDATE timecard
       SET contractor_payment_id = NULL
     WHERE contractor_payment_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.tg_contractor_payment_release_timecards() IS
  'Strips the backing from every timecard a payment settled when that payment is '
  'voided, by any route. The days stay ''paid'' and become unbacked, which is '
  'what puts them in front of somebody on the Unreconciled tab.';

DROP TRIGGER IF EXISTS trg_contractor_payment_release_timecards ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_release_timecards
  AFTER UPDATE OF status ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.tg_contractor_payment_release_timecards();

-- ---------------------------------------------------------------------------
-- 4. The guard
-- ---------------------------------------------------------------------------
-- Refuses to let a timecard BECOME paid without a payment behind it, and
-- refuses to let a paid timecard quietly LOSE a live payment — the second half
-- matters, because without it the flag is trivially restored by setting the id
-- and then nulling it.
--
-- THREE THINGS IT DELIBERATELY ALLOWS:
--
--   * The release above. Clearing the backing is legal precisely when the
--     payment is voided or gone, which is the only state the release leaves
--     behind, and is also what the FK's ON DELETE SET NULL does.
--   * Editing an ALREADY-unbacked paid row. The backlog rows must stay
--     editable — notes, corrections, and the revert in section 6 all touch
--     them, and a guard that froze them would make the queue unworkable.
--   * Reverting to 'approved'. Always legal. Saying "this was never paid" is
--     the correction, never the offence.
--
-- INSERT is covered as well as UPDATE. The brief specified BEFORE UPDATE, but
-- an INSERT that arrives with status='paid' is the identical hole, and nothing
-- in this repo creates a timecard already paid, so closing it costs nothing.
CREATE OR REPLACE FUNCTION public.tg_timecard_paid_requires_payment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM 'paid' OR NEW.contractor_payment_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Data-repair migrations only. Nothing in the application sets this, and it
  -- must stay that way: `set local` scopes it to one transaction, so a repair
  -- script opts itself in explicitly and no other session inherits it.
  IF COALESCE(current_setting('app.allow_unbacked_paid', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'paid' THEN
    -- Already unbacked: an ordinary edit to a backlog row.
    IF OLD.contractor_payment_id IS NULL THEN
      RETURN NEW;
    END IF;
    -- Losing its backing because that payment was voided or deleted.
    IF NOT EXISTS (SELECT 1 FROM contractor_payment cp
                    WHERE cp.id = OLD.contractor_payment_id
                      AND cp.status <> 'voided') THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'A timecard can only be marked paid by recording a payment. Use the Payments screen or record_contractor_payment().';
END;
$function$;

COMMENT ON FUNCTION public.tg_timecard_paid_requires_payment() IS
  'Refuses any transition to timecard.status = ''paid'' with no '
  'contractor_payment_id, and refuses to strip a live payment off a paid row. '
  'Escape hatch: set local app.allow_unbacked_paid = ''on'' — data-repair '
  'migrations only, never the application.';

DROP TRIGGER IF EXISTS trg_timecard_paid_requires_payment ON public.timecard;
CREATE TRIGGER trg_timecard_paid_requires_payment
  BEFORE INSERT OR UPDATE ON public.timecard
  FOR EACH ROW EXECUTE FUNCTION public.tg_timecard_paid_requires_payment();

-- ---------------------------------------------------------------------------
-- 5. payout_run_mark_paid — the other writer, taught to leave evidence
-- ---------------------------------------------------------------------------
-- This is the one function that HAS to be re-emitted. It settles timecards with
-- its own set-based UPDATE, keyed on (staff, facility, period) and filtered to
-- status='approved', and records no covered set anywhere — so unlike
-- record_contractor_payment there is nothing for the stamp trigger to read.
-- Without the change below, the guard in section 4 would reject that UPDATE and
-- every payout run in the app would start failing.
--
-- The stamp goes into the SAME statement that flips the status, taking the id
-- from what mark_disbursement_entry_paid just returned for that worker. The
-- rows the UPDATE matches ARE the covered set, so the link is exact at the
-- moment it is made. Nothing is re-derived afterwards from (staff, llc, period)
-- — which is precisely what breaks on a split payout, where a second check for
-- the same period covers a different set of days (John Conteh's 08/08–08/21
-- Vita Bella payout went out as two checks).
--
-- Body is otherwise IDENTICAL to 20260903120000: signature, state machine,
-- authorization, warnings and return shape are all unchanged. The diff is a
-- declared variable, a guard, and two lines in one UPDATE.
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
  v_pay_id uuid;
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

    -- THE BACKING for this worker's timecards, taken from the payment that was
    -- just written rather than looked up afterwards. mark_disbursement_entry_paid
    -- inserts the ledger row unconditionally and RETURNING-s its id, so this is
    -- never null in practice; the check is here so that if it ever were, the
    -- failure names the cause instead of surfacing as the timecard trigger's
    -- generic refusal three lines later.
    v_pay_id := nullif(v_one->>'contractor_payment_id', '')::uuid;
    if v_pay_id is null then
      raise exception 'The payment for this worker was recorded without a ledger row, so their days cannot be settled. Nothing has been paid.';
    end if;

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
      -- The stamp goes on in the SAME statement that flips the status. The rows
      -- this UPDATE matches ARE the covered set, so the link is exact and
      -- nothing is ever re-derived from (staff, llc, period) — which is what
      -- would go wrong on a split payout, where a second check for the same
      -- period covers different days.
      update timecard t
         set status = 'paid',
             disbursement_batch_id = p_batch_id,
             contractor_payment_id = v_pay_id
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
  'the batch AND to that ledger row. Returns per-worker warnings (notably "no '
  'vendor record") rather than skipping a payment. Never touches '
  'matched_bank_transaction_id.';

REVOKE EXECUTE ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text, uuid, uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. One definition of "unbacked", read by everything
-- ---------------------------------------------------------------------------
-- The detector, the Unreconciled tab and the revert action must agree exactly
-- about which days are in the queue, or a group will alert and then not appear
-- on the screen that is supposed to clear it. So the grouping lives here once.
--
-- The paying company is coalesce(staff.payout_llc_override, facility.llc_id) —
-- the same rule record_contractor_payment and check_ach_enrollment_gaps use, and
-- the one that decides which company pays a worker covering another company's
-- home. Getting this wrong would put a worker's days under a company that never
-- owed them.
--
-- staff_role_assignment is NOT joined here at all. Duplicate active rows for the
-- same home have already caused a real overpayment in this system; nothing in
-- this queue needs a role, so nothing reaches for one.
CREATE OR REPLACE VIEW public.v_unbacked_paid_timecard AS
SELECT
  t.staff_id,
  btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, ''))  AS worker,
  COALESCE(s.payout_llc_override, f.llc_id)                             AS llc_id,
  -- Named in full, always. An alert that says LLC-0005 makes the reader look it
  -- up; one that says Golden Residence Senior Care does not.
  COALESCE(l.dba_name, l.name)                                          AS llc_name,
  -- Pay periods cover every paid day in the table today. The coalesce is
  -- defensive: a day outside every period becomes its own one-day group rather
  -- than collapsing into a null-period bucket with everyone else's.
  COALESCE(p.period_start, t.work_date)                                 AS period_start,
  COALESCE(p.period_end,   t.work_date)                                 AS period_end,
  t.id                                                                  AS timecard_id,
  t.work_date,
  t.facility_id,
  COALESCE(t.pay_days, 0)                                               AS pay_days,
  COALESCE(s.pay_rate, 0)                                               AS rate,
  s.payment_method,
  -- timecard has no paid_at column — the flag was set by a bare UPDATE, which
  -- is the whole problem — so updated_at is the closest honest record of when
  -- the days were flipped. For the 2026-08-24 bulk mark it IS that timestamp.
  t.updated_at
FROM public.timecard t
JOIN public.facility f ON f.id = t.facility_id
JOIN public.staff    s ON s.id = t.staff_id
JOIN public.llc      l ON l.llc_id = COALESCE(s.payout_llc_override, f.llc_id)
-- LATERAL ... LIMIT 1, not a plain join. pay_period has no constraint stopping
-- two rows from overlapping (none do today, and this was checked), and a plain
-- join against an overlap would emit the same timecard twice — doubling the day
-- count and the money on a queue whose entire purpose is to be counted.
LEFT JOIN LATERAL (
  SELECT pp.period_start, pp.period_end
    FROM public.pay_period pp
   WHERE t.work_date BETWEEN pp.period_start AND pp.period_end
   ORDER BY pp.period_start
   LIMIT 1
) p ON true
WHERE t.status = 'paid'
  AND t.contractor_payment_id IS NULL
  AND COALESCE(t.is_time_off, false) = false
  AND COALESCE(t.pay_code, 'regular') = 'regular';

COMMENT ON VIEW public.v_unbacked_paid_timecard IS
  'Every timecard sitting at status=paid with no contractor_payment behind it, '
  'with the paying company and pay period resolved. Single source for '
  'check_unbacked_paid_timecards, get_unbacked_paid_timecards and the Payments '
  'screen''s Unreconciled tab.';

-- Revoked from authenticated as well as anon. Supabase grants SELECT on new
-- objects in public by default, and the view runs with its owner's privileges,
-- so leaving that grant would let any signed-in user read pay rates straight
-- past the payroll tier. The two functions below are the only way in, and they
-- check the caller themselves.
REVOKE ALL ON public.v_unbacked_paid_timecard FROM public, anon, authenticated;

-- ── The reader behind the Unreconciled tab ──────────────────────────────────
-- SECURITY DEFINER for the same reason get_contractor_payments is: the screen
-- is gated on the payroll tier while contractor_payment is finance-only at the
-- RLS layer. It raises for anyone outside both tiers rather than returning an
-- empty list, which would read as "nothing is unreconciled".
DROP FUNCTION IF EXISTS public.get_unbacked_paid_timecards(text, date);
CREATE FUNCTION public.get_unbacked_paid_timecards(
  p_llc_id       text DEFAULT NULL,
  p_period_start date DEFAULT NULL
) RETURNS TABLE (
  staff_id uuid, worker text, llc_id text, llc_name text,
  period_start date, period_end date,
  days_count int, days numeric, rate numeric, estimated numeric,
  marked_paid_on date, payment_method text, timecard_ids uuid[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (public.can_run_payout() OR public.has_finance_access()) THEN
    RAISE EXCEPTION 'Not authorized to read unreconciled paid timecards';
  END IF;

  RETURN QUERY
  SELECT v.staff_id, max(v.worker), v.llc_id, max(v.llc_name),
         v.period_start, v.period_end,
         count(*)::int,
         sum(v.pay_days),
         max(v.rate),
         round(sum(v.pay_days * v.rate), 2),
         max(v.updated_at AT TIME ZONE 'America/Los_Angeles')::date,
         max(v.payment_method),
         array_agg(v.timecard_id ORDER BY v.work_date)
    FROM public.v_unbacked_paid_timecard v
   WHERE (p_llc_id       IS NULL OR v.llc_id = p_llc_id)
     AND (p_period_start IS NULL OR v.period_start = p_period_start)
   GROUP BY v.staff_id, v.llc_id, v.period_start, v.period_end
   -- Biggest money first: that is the order the backlog gets worked in.
   ORDER BY round(sum(v.pay_days * v.rate), 2) DESC, max(v.worker);
END;
$function$;

COMMENT ON FUNCTION public.get_unbacked_paid_timecards(text, date) IS
  'The Unreconciled tab''s reader: paid days with no payment on record, grouped '
  'by worker + paying company + pay period, largest amount first.';

-- ── Reverting a group that was never actually paid ──────────────────────────
-- The honest correction when no payment can be found in the bank statement.
-- The days go back to 'approved' and reappear as genuinely owed.
--
-- It refuses to touch a BACKED timecard. Undoing a real payment is a void, and
-- a void has to reverse the ledger row, the check register, the adjustments and
-- the loan installment too — void_contractor_payment does all of that, and this
-- must never become a way around it.
DROP FUNCTION IF EXISTS public.revert_unbacked_paid_timecards(uuid[], text, boolean);
CREATE FUNCTION public.revert_unbacked_paid_timecards(
  p_timecard_ids uuid[],
  p_reason       text,
  -- Defaults TRUE, the same brake record_contractor_payment and
  -- void_contractor_payment carry. A bare call reports what would change.
  p_dry_run      boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_reason   text;
  v_reverted int := 0;
  v_backed   int := 0;
  v_days     numeric := 0;
  v_actor    text;
  v_result   jsonb;
BEGIN
  IF NOT public.can_run_payout() THEN
    RAISE EXCEPTION 'Not authorized to revert paid timecards';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'A revert needs a typed reason — it is the only record of why these days went back to owed.');
  END IF;

  IF p_timecard_ids IS NULL OR array_length(p_timecard_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'No days were selected.');
  END IF;

  -- Refuse the whole call if ANY selected row has a payment behind it, rather
  -- than silently reverting the rest.
  SELECT count(*) INTO v_backed
    FROM timecard
   WHERE id = ANY(p_timecard_ids) AND contractor_payment_id IS NOT NULL;
  IF v_backed > 0 THEN
    RETURN jsonb_build_object('ok', false,
      'error', format('%s of these days have a payment on record. Void that payment instead — reverting would leave the money unaccounted for.', v_backed));
  END IF;

  SELECT COALESCE(email, 'unknown') INTO v_actor
    FROM user_profile WHERE id = auth.uid();

  BEGIN
    UPDATE timecard
       SET status = 'approved',
           contractor_payment_id = NULL,
           notes = btrim(COALESCE(notes, '') || ' — REVERTED TO APPROVED '
                         || to_char((now() AT TIME ZONE 'America/Los_Angeles')::date, 'YYYY-MM-DD')
                         || ' by ' || COALESCE(v_actor, 'unknown') || ': ' || v_reason)
     WHERE id = ANY(p_timecard_ids)
       AND status = 'paid'
       AND contractor_payment_id IS NULL;
    GET DIAGNOSTICS v_reverted = ROW_COUNT;

    SELECT COALESCE(sum(COALESCE(pay_days, 0)), 0) INTO v_days
      FROM timecard WHERE id = ANY(p_timecard_ids);

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'days_reverted', v_reverted,
      'pay_days', v_days,
      'reason', v_reason,
      'selected', array_length(p_timecard_ids, 1));

    IF p_dry_run THEN
      RAISE EXCEPTION USING errcode = 'TCRV1', message = 'dry_run_rollback';
    END IF;
  EXCEPTION
    WHEN sqlstate 'TCRV1' THEN
      NULL;   -- every write above is rolled back; v_result is a variable and survives
  END;

  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.revert_unbacked_paid_timecards(uuid[], text, boolean) IS
  'Sends unbacked paid days back to ''approved'' so they show as owed again, '
  'with the typed reason appended to each timecard''s notes. Refuses any day '
  'that HAS a payment behind it — that is a void, not a revert. p_dry_run '
  'defaults to true.';

REVOKE EXECUTE ON FUNCTION public.get_unbacked_paid_timecards(text, date) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.revert_unbacked_paid_timecards(uuid[], text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_unbacked_paid_timecards(text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revert_unbacked_paid_timecards(uuid[], text, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. The detector
-- ---------------------------------------------------------------------------
-- Same shape as check_ach_enrollment_gaps, deliberately: p_dry_run DEFAULTS TO
-- TRUE and writes nothing, findings land in an ON COMMIT DROP temp table, alerts
-- are written one per group with a context_key, and the run self-resolves any
-- alert whose group no longer appears. So a group that gets reconciled closes
-- its own alert on the next morning's run, and #730's resolve_alert_tasks then
-- cancels the task it became.
--
-- p_promote_warnings is the SECOND of two promotion gates, and today the first
-- one is shut: the promoter does not allow-list this alert type at all (section
-- 8), so nothing here becomes a task yet. Alerts are still raised for every
-- group, and the Unreconciled tab is where the backlog gets worked.
--
-- This flag matters on the day the type IS allow-listed: it defaults to false,
-- so even then only critical groups would mint tasks and warnings would stay on
-- the alerts screen. Opening that up later is one word in the cron job below.
DROP FUNCTION IF EXISTS public.check_unbacked_paid_timecards(boolean, boolean);
CREATE FUNCTION public.check_unbacked_paid_timecards(
  p_dry_run           boolean DEFAULT true,
  p_promote_warnings  boolean DEFAULT false
) RETURNS TABLE (
  staff_id uuid, worker text, llc_id text, llc_name text,
  period_start date, period_end date,
  days_count int, days numeric, rate numeric, estimated numeric,
  marked_paid_on date, severity text, age_days int
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  r       record;
  v_today date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
BEGIN
  DROP TABLE IF EXISTS _unbacked;
  CREATE TEMP TABLE _unbacked ON COMMIT DROP AS
  WITH grp AS (
    SELECT v.staff_id, max(v.worker) AS worker, v.llc_id, max(v.llc_name) AS llc_name,
           v.period_start, v.period_end,
           count(*)::int AS days_count,
           sum(v.pay_days) AS days,
           max(v.rate) AS rate,
           round(sum(v.pay_days * v.rate), 2) AS estimated,
           max(v.updated_at AT TIME ZONE 'America/Los_Angeles')::date AS marked_paid_on
      FROM public.v_unbacked_paid_timecard v
     GROUP BY v.staff_id, v.llc_id, v.period_start, v.period_end
  )
  SELECT g.*,
         (v_today - g.period_end)::int AS age_days,
         -- Over $2,000, or work that ended more than 30 days ago. Either one
         -- means somebody has been waiting on real money long enough that it
         -- should not sit behind a warning chip.
         CASE WHEN g.estimated > 2000 OR g.period_end < v_today - 30
              THEN 'critical' ELSE 'warning' END AS severity
    FROM grp g;

  IF NOT p_dry_run THEN
    FOR r IN SELECT * FROM _unbacked LOOP
      INSERT INTO system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at, source_entity_type, source_entity_id,
        llc_id, escalation_status, promotable)
      VALUES ('paid_without_payment_record', 'workforce',
        r.severity,
        ARRAY['executive_director','accounting_manager'],
        'unbacked_paid:' || r.staff_id::text || ':' || r.llc_id || ':' || r.period_start::text,
        r.worker || ' shows ' || r.days_count || ' paid day(s) at ' || r.llc_name
          || ' with no payment on record',
        'Pay period ' || to_char(r.period_start, 'Mon DD') || ' – ' || to_char(r.period_end, 'Mon DD YYYY')
          || '. ' || r.days_count || ' day(s)'
          || COALESCE(' at $' || to_char(r.rate, 'FM999999.00') || '/day', '')
          || ', about $' || to_char(COALESCE(r.estimated, 0), 'FM999999.00') || '. '
          || 'The days were flipped to paid on ' || to_char(r.marked_paid_on, 'Mon DD YYYY')
          || ', but no contractor payment was ever recorded against them, so '
          || r.worker || ' is not showing as owed on any screen. '
          || 'Find the payment in the bank statement and record it on the Payments screen, '
          || 'or send the days back to approved if no payment was made.',
        '/payments?tab=unreconciled', now(), 'staff', r.staff_id::text,
        r.llc_id, 'none',
        (r.severity = 'critical' OR p_promote_warnings))
      ON CONFLICT DO NOTHING;
    END LOOP;

    -- Self-resolve: the group is gone, so the days are backed (or reverted).
    UPDATE system_alert a
       SET resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'Every day in this group now has a payment on record, or was reverted to approved.',
           updated_at = now()
     WHERE a.context_key LIKE 'unbacked_paid:%'
       AND a.resolved_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM _unbacked g
          WHERE 'unbacked_paid:' || g.staff_id::text || ':' || g.llc_id || ':' || g.period_start::text
                = a.context_key);
  END IF;

  RETURN QUERY
    SELECT g.staff_id, g.worker, g.llc_id, g.llc_name, g.period_start, g.period_end,
           g.days_count, g.days, g.rate, g.estimated, g.marked_paid_on, g.severity, g.age_days
      FROM _unbacked g
     ORDER BY g.estimated DESC, g.worker;
END;
$function$;

COMMENT ON FUNCTION public.check_unbacked_paid_timecards(boolean, boolean) IS
  'Finds timecards sitting at paid with no contractor_payment behind them, '
  'grouped by worker + paying company + pay period, and raises one system_alert '
  'per group. p_dry_run defaults to true and writes nothing. No alert of this '
  'type becomes a task today — promote_alerts_to_tasks does not allow-list it '
  'while the backlog is large. p_promote_warnings marks which groups WOULD be '
  'promotable when it is: critical only, by default.';

REVOKE EXECUTE ON FUNCTION public.check_unbacked_paid_timecards(boolean, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.check_unbacked_paid_timecards(boolean, boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. The alert bridge learns the new type
-- ---------------------------------------------------------------------------
-- Re-emitted from 20260903130000 with exactly three changes, all of them
-- visible in the diff against that file:
--
--   1. the driving query honours system_alert.promotable;
--   2. the acceptance-criteria CASE gains a branch for the new type, ready for
--      the day it is allow-listed;
--   3. the allow-list default is UNCHANGED, and carries a comment saying why
--      'paid_without_payment_record' is deliberately not in it yet.
--
-- Everything else — the task_% feedback-loop guard, the assignee resolution,
-- the priority mapping, the ACH due-date parsing, the dry-run rollback — is
-- byte-identical to what merged in #730.
create or replace function public.promote_alerts_to_tasks(
  p_dry_run     boolean default true,
  -- Opt-in allow-list; see the header. NULL means "every type except the
  -- task_% notification family", which is denied in the query regardless.
  -- 'paid_without_payment_record' is DELIBERATELY NOT HERE. Its detector finds
  -- 263 groups on the first run, 176 of them critical, and minting 176 tasks in
  -- one morning would bury the 10 open ach_enrollment_gap tasks that have a real
  -- 09/08 bank cutoff behind them — and teach the assignee to ignore the duty
  -- list, which is the exact failure this work exists to prevent. The alerts are
  -- still raised and the Payments screen's Unreconciled tab is the work surface
  -- for that backlog. Add the type here once it is under ~20 open groups.
  p_alert_types text[] default array['ach_enrollment_gap', 'lost_timesheet_submission',
                                    'pay_period_gap']
)
returns table (alert_id uuid, task_id uuid, assignee_email text, title text, action text)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r           record;
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_assignee  uuid;
  v_email     text;
  v_task      uuid;
  v_due       date;
  v_setup_txt text;
  v_ac        text;
  v_prio      text;
  v_acc       jsonb := '[]'::jsonb;   -- survives the dry-run rollback; DB writes do not
begin
  -- Inner block so a dry run can exercise the REAL insert path — every NOT NULL,
  -- every CHECK, every FK — and then throw it all away. A dry run that only
  -- SELECTed would happily "pass" on a task row the database would reject.
  begin
    for r in
      select a.id, a.alert_type, a.severity, a.notify_roles, a.title, a.description,
             a.resident_id, a.facility_id
        from public.system_alert a
       where a.resolved_at is null
         and a.task_id is null
         -- The detector's own promotion gate. check_unbacked_paid_timecards
         -- writes promotable=false on its 'warning' groups so that a 263-alert
         -- backlog does not arrive in one person's duty list as 263 tasks; the
         -- warnings stay visible on the alerts screen and on the Payments
         -- screen's Unreconciled tab. Every other detector leaves the column at
         -- its true default and is unaffected.
         and coalesce(a.promotable, true)
         -- Never promote a notification about a task into a task. This is the
         -- feedback-loop guard and it is NOT bypassable via p_alert_types.
         and coalesce(a.alert_type, '') not like 'task\_%'
         and (p_alert_types is null or a.alert_type = any (p_alert_types))
         and coalesce(trim(a.title), '') <> ''
       order by a.triggered_at, a.id
    loop
      -- ── Assignee, from notify_roles via functional_assignment ──────────────
      -- functional_assignment.assigned_role joined to user_profile.email
      -- CASE-INSENSITIVELY is the repo's role resolution (src/lib/userVisibility.js);
      -- user_profile.role is admin/user RBAC and is deliberately NOT used here.
      --
      -- Troy's app_manager account (and IT) are infrastructure identities that
      -- every operator picker in this repo hides. They are excluded at the PERSON
      -- level — not merely by role — so a human who also holds app_manager can
      -- never be silently handed operational work, unless the alert explicitly
      -- names a system role in notify_roles.
      v_assignee := null; v_email := null;

      select up.id, up.email
        into v_assignee, v_email
        from public.functional_assignment fa
        join public.user_profile up on lower(up.email) = lower(fa.user_email)
       where fa.assigned_role = any (coalesce(r.notify_roles, array[]::text[]))
         and coalesce(up.is_active, false)
         and (
           not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
           or exists (
             select 1 from unnest(coalesce(r.notify_roles, array[]::text[])) x
              where lower(x) in ('app_manager', 'it_department'))
         )
       order by array_position(r.notify_roles, fa.assigned_role),  -- honour the order the detector listed
                up.created_at, lower(up.email)                     -- then stable, so re-runs agree
       limit 1;

      -- Fallback: the executive_director holder. Same system-identity exclusion.
      -- This is what catches 'office_manager' on check_pay_period_coverage's
      -- alerts — a role with no holder in functional_assignment today.
      if v_assignee is null then
        select up.id, up.email
          into v_assignee, v_email
          from public.functional_assignment fa
          join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where lower(fa.assigned_role) = 'executive_director'
           and coalesce(up.is_active, false)
           and not exists (
             select 1 from public.functional_assignment fa2
              where lower(fa2.user_email) = lower(up.email)
                and lower(fa2.assigned_role) in ('app_manager', 'it_department'))
         order by up.created_at, lower(up.email)
         limit 1;
      end if;

      -- An unassigned task is a task nobody does. Report the gap instead of
      -- manufacturing one and calling the alert handled.
      if v_assignee is null then
        v_acc := v_acc || jsonb_build_object(
          'alert_id', r.id, 'task_id', null, 'assignee_email', null,
          'title', r.title, 'action', 'skipped: no assignee');
        continue;
      end if;

      -- ── Acceptance criteria (NOT NULL on task) ────────────────────────────
      -- Keyed off the REAL alert_type values, with the briefed names accepted as
      -- aliases (see header note 1).
      v_ac := case r.alert_type
        when 'ach_enrollment_gap' then
          'Payee added in the bank portal for this worker at this company, or a live check issued instead. Confirm which.'
        when 'lost_timesheet_submission' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'orphaned_timesheet_link' then
          'Timecard located or re-issued, and the submission accounted for.'
        when 'paid_without_payment_record' then
          'Payment located in the bank statement and recorded, or the days reverted to approved because no payment was made.'
        when 'pay_period_gap' then
          'Missing pay period created, or confirmed not needed.'
        when 'pay_period_coverage_gap' then
          'Missing pay period created, or confirmed not needed.'
        else
          'Reviewed and resolved. Note what action was taken.'
      end;

      -- ── Due date ──────────────────────────────────────────────────────────
      -- Everything is due today unless the alert names a real deadline. For an
      -- ACH gap that deadline is the bank cutoff the detector already wrote into
      -- the description ("Submit to the bank by Sep 08 (11 day(s) from today)") —
      -- the whole point of the exercise, so the task is due when the money is,
      -- not when the alert happened to fire.
      v_due := v_today;
      if r.alert_type = 'ach_enrollment_gap' then
        v_setup_txt := substring(coalesce(r.description, '') from 'by ([A-Z][a-z][a-z] [0-9]{1,2})');
        if v_setup_txt is not null then
          begin
            -- The detector prints no year. Pick the one that puts the cutoff
            -- nearest today, so a Dec→Jan cutoff does not land 11 months stale.
            v_due := to_date(v_setup_txt || ' ' || extract(year from v_today)::text, 'Mon DD YYYY');
            if    v_due < v_today - 180 then v_due := (v_due + interval '1 year')::date;
            elsif v_due > v_today + 180 then v_due := (v_due - interval '1 year')::date;
            end if;
          exception when others then
            v_due := v_today;   -- unparseable text must never cost us the task
          end;
        end if;
      end if;

      -- See header note 2 for why this is not 'urgent'/'high'.
      v_prio := case when r.severity = 'critical' then 'high' else 'normal' end;

      insert into public.task (
        title, description, acceptance_criteria, due_date, priority,
        source, source_entity_type, source_entity_id,
        task_type, assigned_to, status,
        resident_id, facility_id, last_activity_at)
      values (
        r.title, r.description, v_ac, v_due, v_prio,
        'system_alert', 'system_alert', r.id,
        -- task_type carries the detector's alert_type so the Tasks screen can
        -- name the detector in the "Auto" chip without a second query.
        r.alert_type, v_assignee, 'pending',
        r.resident_id, r.facility_id, now())
      returning id into v_task;

      update public.system_alert
         set task_id = v_task, updated_at = now()
       where id = r.id;

      v_acc := v_acc || jsonb_build_object(
        'alert_id', r.id, 'task_id', v_task, 'assignee_email', v_email,
        'title', r.title, 'action', case when p_dry_run then 'would create' else 'created' end);
    end loop;

    perform public.resolve_alert_tasks();

    if p_dry_run then
      raise exception using errcode = 'ALRT1', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'ALRT1' then
      -- Every database write above is rolled back here. v_acc is a PL/pgSQL
      -- variable, not a table, so the plan itself survives to be returned.
      null;
  end;

  return query
    select (x->>'alert_id')::uuid, (x->>'task_id')::uuid,
           x->>'assignee_email', x->>'title', x->>'action'
      from jsonb_array_elements(v_acc) x;
end;
$$;

comment on function public.promote_alerts_to_tasks(boolean, text[]) is
  'Turns open system_alert rows into assigned, dated tasks in the assignee''s duty '
  'list. Idempotent (skips any alert that already has a task_id). p_dry_run '
  'DEFAULTS TO TRUE and rolls back everything it did, returning the plan only. '
  'p_alert_types is an opt-in allow-list; the task_% notification family is always '
  'denied to prevent an alert->task->alert feedback loop, and system_alert.promotable '
  'lets a detector raise an alert without minting a task for it.';

revoke all on function public.promote_alerts_to_tasks(boolean, text[]) from public, anon;
grant execute on function public.promote_alerts_to_tasks(boolean, text[]) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Schedule
-- ---------------------------------------------------------------------------
-- pg_cron evaluates in UTC and every existing detector job is written that way,
-- so 08:40 PT is '40 15 * * *', NOT '40 8 * * *' — which would fire at 01:40 PT,
-- six hours before the other detectors and the morning promotion pass.
--
--     check-pay-period-coverage-daily   20 15 * * *   08:20 PT
--     check-ach-enrollment-gaps-daily   25 15 * * *   08:25 PT
--     check-orphaned-timesheet-links    35 15 * * *   08:35 PT
--     check-unbacked-paid-timecards     40 15 * * *   08:40 PT   <- this
--     promote-alerts-to-tasks           45 15 * * *   08:45 PT
--     send-alert-task-emails            50 15 * * *   08:50 PT
--
-- Slotted last among the detectors and ahead of the promoter, which is where it
-- belongs for the day this type is allow-listed. TODAY IT IS NOT: the promoter
-- skips 'paid_without_payment_record' entirely (see section 8), so this job
-- raises alerts and nothing else. That is the intended state while the backlog
-- is large — the Unreconciled tab is the work surface, not the duty list.
create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'check-unbacked-paid-timecards') then
    perform cron.unschedule('check-unbacked-paid-timecards');
  end if;
  perform cron.schedule(
    'check-unbacked-paid-timecards',
    '40 15 * * *',
    -- (false, false) = write the alerts, critical-only promotion. Opening
    -- warnings up to task promotion once the backlog is worked down is
    -- `select public.check_unbacked_paid_timecards(false, true);` here.
    $job$ select public.check_unbacked_paid_timecards(false, false); $job$
  );
end
$$;

notify pgrst, 'reload schema';

-- ── Observability ───────────────────────────────────────────────────────────
--   -- What would tonight's run find? (writes nothing)
--   select * from public.check_unbacked_paid_timecards();
--
--   -- The queue, by company, largest first:
--   select llc_name, count(*) groups, sum(estimated) amount
--     from public.check_unbacked_paid_timecards() group by 1 order by 3 desc;
--
--   -- Open alerts. task_id is null for all of them today: this type is not
--   -- allow-listed by the promoter yet. `promotable` shows which ones WOULD
--   -- mint a task on the day it is, and is the number to watch fall below ~20.
--   select a.severity, a.promotable, a.title, t.assigned_to, t.status
--     from system_alert a left join task t on t.id = a.task_id
--    where a.alert_type = 'paid_without_payment_record' and a.resolved_at is null
--    order by a.severity, a.title;
--
--   -- Prove the guard is live (should raise):
--   --   update timecard set status = 'paid' where id = '<some approved row>';
