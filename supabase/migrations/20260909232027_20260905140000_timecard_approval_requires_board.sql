-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- A timecard can only be APPROVED for a home the board actually puts that
-- caregiver at.
-- ============================================================================
-- THE INCIDENT (2026-08-31, shift c4aed31c-0b2f-4856-85a1-707eae7c4a73).
-- The shift at #29 Legacy Lane Senior Living II was created for Deaja Colline
-- Malcolm, swapped to Shanice Downer, and the timesheet link was emailed to
-- Shanice on 08/30. On 08/31 at 10:58 it was swapped BACK to Deaja. Shanice
-- still held the link; she submitted with it on 09/01, and a lead approved the
-- card (timecard 3b061a5e-f105-48a1-bb34-163eaa0f1075) that same evening.
--
-- The result was an approved, locked timecard on the wrong home and therefore
-- the wrong LLC: Legacy Senior Living would have paid Shanice for a day she
-- spent at #15 Abounding Peace Elderly Care. Nothing on the approval screen
-- suggested anything was wrong. The reviewer saw a name, a date and hours.
--
-- Deaja submitted her own card for the same shift and it was ALSO approved, so
-- one shift produced two approved timecards at two different homes — which is
-- how this got noticed at all.
--
-- ── THE RULE ────────────────────────────────────────────────────────────────
-- Before a timecard may move INTO 'approved', the board must agree that this
-- caregiver was at THIS home on THIS date: a schedule_assignment row exists
-- with the same (staff_id, facility_id, service_date). Match -> approve, no
-- friction. No match -> refuse, and say exactly what is wrong.
--
-- On production data that is 2,621 of the 2,673 cards ever approved or paid
-- (98.1%) passing silently, and all 8 currently-pending cards.
--
-- ── THE DECISION THIS CHANGE HAD TO MAKE: COVERAGE SHIFTS ───────────────────
-- A caregiver covering a home they were not scheduled at is normal here, and
-- treating that as a mismatch has already produced one false alarm:
-- check_orphaned_timesheet_links matched timecards on facility_id and so read
-- every coverage shift as a lost submission (Asena Motubula, 08/15, link at
-- #19 Villa Natomas, timecard at #25 Sacramento Senior Living, paid). That
-- function was fixed by dropping facility from the join.
--
-- So there are two distinct populations here, and they are NOT the same
-- situation:
--
--   ON THE BOARD SOMEWHERE ELSE that day  (17 rows in all of history)
--   ON THE BOARD NOWHERE that day         (35 rows in all of history)
--
-- BOTH ARE REFUSED. That is a deliberate choice, and the reason is the
-- incident itself: Shanice WAS on the board on 08/31 — at #15 Abounding Peace.
-- A rule that waved through "on the board somewhere else" would have approved
-- the exact card this guard exists to stop, and would have gone on approving
-- it: the same wrong-home pattern for the same two people appears on 07/28,
-- 07/29, 07/30, 08/04, 08/05 and 08/06, all already paid, plus Deaja's mirror
-- card on 08/04. "On the board somewhere else" is not evidence of coverage; it
-- is evidence that the board and the card disagree about which LLC owes the
-- money, which is the whole problem.
--
-- The two cases still get DIFFERENT messages, because the reviewer's next
-- action differs: for "somewhere else" the message names the home the board
-- has them at (usually a swap that was never recorded); for "nowhere" it says
-- plainly that the board has no shift for them at all that day (usually
-- genuine uncovered coverage, or a day nobody scheduled).
--
-- Neither case is a dead end. Both resolve the same two ways, and both are
-- named in the message:
--   * the submitter really worked that home  -> fix the board, then approve;
--   * they did not                           -> reject the timecard.
-- Fixing the board is not a workaround. The board is what the payout preview,
-- the LLC attribution and every schedule-driven report read, so a coverage
-- shift that is not on the board is already mis-stated everywhere else.
--
-- ── WHAT THIS DOES NOT TOUCH ────────────────────────────────────────────────
-- ONLY transitions INTO 'approved', and only from a not-yet-settled state.
-- 2,190 timecards are already 'paid' and 483 already 'approved'; not one row is
-- read, rewritten or re-validated by this migration. Specifically:
--
--   editing an approved row      OLD.status = 'approved' -> the WHEN clause is
--                                false, the trigger never fires;
--   rejecting                    NEW.status = 'rejected' -> never fires;
--   reverting a payment          void_contractor_payment() and
--                                void_disbursement_payment() put settled cards
--                                back 'paid' -> 'approved'. EXEMPTED by
--                                `OLD.status IS DISTINCT FROM 'paid'`: money
--                                that has already moved must always be able to
--                                come back, and that row was approved once
--                                under whatever rules applied then;
--   paying                       NEW.status = 'paid' -> never fires;
--   the portal                   timesheet-portal writes 'pending' on submit
--                                and on correction -> never fires.
--
-- The guard is a BEFORE trigger with a WHEN clause rather than a check inside
-- an approval RPC because there is no approval RPC: both screens approve with
-- a PostgREST UPDATE on timecard (setTimecardStatus / bulkSetStatus in
-- src/lib/timesheetsData.js). A trigger is the only place it cannot be
-- bypassed, and the WHEN clause makes the "transitions into approved only"
-- claim readable straight out of pg_get_triggerdef().
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The question, asked in one place
-- ---------------------------------------------------------------------------
-- 'match'       the board has this caregiver at this home on this date
-- 'other_home'  the board has them that day, but at some other home
-- 'no_board'    the board has no shift for them at any home that day
--
-- CANCELLED SHIFTS COUNT. schedule_assignment.status is 'scheduled' or
-- 'cancelled', and a cancelled row still records that the board placed this
-- person at this home on this day. A caregiver who submitted against a shift
-- that was later cancelled has a real timecard that still has to pay (see the
-- CancelledBadge note in src/components/timesheets/timesheetView.jsx), so
-- filtering cancelled rows out here would invent a brand-new class of blocked
-- card. The question this function asks is "does the board place this person
-- here", not "is the shift still on".
--
-- A schedule_assignment with staff_id NULL is an unfilled slot and matches
-- nobody — the equality already excludes it.
CREATE OR REPLACE FUNCTION public.timecard_board_match(
  p_staff_id    uuid,
  p_facility_id uuid,
  p_work_date   date
) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN p_staff_id IS NULL OR p_facility_id IS NULL OR p_work_date IS NULL
      THEN 'unknown'
    WHEN EXISTS (
      SELECT 1 FROM public.schedule_assignment sa
       WHERE sa.staff_id     = p_staff_id
         AND sa.facility_id  = p_facility_id
         AND sa.service_date = p_work_date
    ) THEN 'match'
    WHEN EXISTS (
      SELECT 1 FROM public.schedule_assignment sa
       WHERE sa.staff_id     = p_staff_id
         AND sa.service_date = p_work_date
    ) THEN 'other_home'
    ELSE 'no_board'
  END;
$$;

COMMENT ON FUNCTION public.timecard_board_match(uuid, uuid, date) IS
  'Does the schedule board put this caregiver at this home on this date? '
  'Returns match / other_home / no_board (or unknown when an input is null). '
  'Cancelled schedule_assignment rows COUNT as placement — see the migration '
  'header. The single definition behind the approval guard; its JavaScript '
  'twin for the screens is src/lib/timecardBoardGuard.js.';

-- ---------------------------------------------------------------------------
-- 2. The refusal, in words a lead can act on
-- ---------------------------------------------------------------------------
-- Returns NULL when the card is fine. Otherwise the whole message: who
-- submitted, who the board says was at that home, the home BY NAME (facility
-- .name already carries the '#NN ' prefix the office uses to name homes), the
-- date, and the two resolutions.
--
-- The '#NN ' prefix is deliberately KEPT here. CLAUDE.md §3.8 strips it from
-- PDFs and anything a payer sees; this is an internal message to a reviewer
-- looking at a screen where every home is named by its number.
--
-- Dates are formatted 'Mon DD, YYYY' to match fmtDate() in
-- src/lib/timesheetsData.js, so the UI warning and the database refusal read
-- identically. work_date is a DATE column, so there is no timezone to get
-- wrong here (CLAUDE.md §3.10 is about DERIVING today's date, which this does
-- not do).
CREATE OR REPLACE FUNCTION public.timecard_board_block_message(
  p_staff_id    uuid,
  p_facility_id uuid,
  p_work_date   date
) RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_kind      text;
  v_submitter text;
  v_home      text;
  v_date      text;
  v_here      text;
  v_elsewhere text;
BEGIN
  v_kind := public.timecard_board_match(p_staff_id, p_facility_id, p_work_date);
  IF v_kind IN ('match', 'unknown') THEN
    RETURN NULL;
  END IF;

  SELECT btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, ''))
    INTO v_submitter
    FROM public.staff s WHERE s.id = p_staff_id;
  v_submitter := coalesce(nullif(v_submitter, ''), 'This caregiver');

  SELECT f.name INTO v_home FROM public.facility f WHERE f.id = p_facility_id;
  v_home := coalesce(v_home, 'this home');

  v_date := to_char(p_work_date, 'FMMon FMDD, YYYY');

  -- Who the board DOES have at the home the card was filed against. This is the
  -- fact that made the incident legible after the event and that the approval
  -- screen never showed: on 08/31 it was Deaja, not Shanice.
  SELECT string_agg(DISTINCT btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), ', ')
    INTO v_here
    FROM public.schedule_assignment sa
    JOIN public.staff s ON s.id = sa.staff_id
   WHERE sa.facility_id  = p_facility_id
     AND sa.service_date = p_work_date;

  -- …and where the board has the SUBMITTER instead, when it has them anywhere.
  SELECT string_agg(DISTINCT f.name, ', ')
    INTO v_elsewhere
    FROM public.schedule_assignment sa
    JOIN public.facility f ON f.id = sa.facility_id
   WHERE sa.staff_id     = p_staff_id
     AND sa.service_date = p_work_date;

  RETURN v_submitter || ' is not on the schedule board for ' || v_home
      || ' on ' || v_date || '. '
      || CASE WHEN v_here IS NULL
              THEN 'The board has nobody at that home that day. '
              ELSE 'The board has ' || v_here || ' at that home that day. '
         END
      || CASE WHEN v_kind = 'other_home'
              THEN v_submitter || ' is on the board at ' || coalesce(v_elsewhere, 'another home')
                   || ' that day, so approving this would pay them from the wrong home''s LLC. '
              ELSE v_submitter || ' is not on the board at any home that day. '
         END
      || 'Fix the schedule board if ' || v_submitter || ' really worked ' || v_home
      || ' that day, then approve. Reject this timecard if they did not work it.';
END;
$$;

COMMENT ON FUNCTION public.timecard_board_block_message(uuid, uuid, date) IS
  'The refusal text for a timecard whose caregiver is not on the board at its '
  'home on its date: who submitted, who the board has there, the home by name, '
  'the date, and the two resolutions. NULL when the card matches the board.';

-- ---------------------------------------------------------------------------
-- 3. The guard
-- ---------------------------------------------------------------------------
-- One trigger function, two triggers, because a WHEN clause on an INSERT
-- trigger cannot reference OLD. Both are BEFORE, so a refused approval leaves
-- the row exactly as it was.
CREATE OR REPLACE FUNCTION public.tg_timecard_approval_requires_board()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_msg text;
BEGIN
  v_msg := public.timecard_board_block_message(NEW.staff_id, NEW.facility_id, NEW.work_date);
  IF v_msg IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = v_msg,
      ERRCODE = 'check_violation',
      HINT    = 'A timecard can only be approved for a home the schedule board '
                'puts this caregiver at on this date.';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.tg_timecard_approval_requires_board() IS
  'Refuses a timecard moving INTO status ''approved'' when the schedule board '
  'does not put its caregiver at its home on its date. Fired only by the two '
  'triggers below, whose WHEN clauses scope it to that transition.';

DROP TRIGGER IF EXISTS trg_timecard_approval_requires_board ON public.timecard;
CREATE TRIGGER trg_timecard_approval_requires_board
  BEFORE UPDATE ON public.timecard
  FOR EACH ROW
  WHEN (
    NEW.status = 'approved'
    AND OLD.status IS DISTINCT FROM 'approved'  -- editing an approved row: untouched
    AND OLD.status IS DISTINCT FROM 'paid'      -- unwinding a payment: untouched
  )
  EXECUTE FUNCTION public.tg_timecard_approval_requires_board();

DROP TRIGGER IF EXISTS trg_timecard_insert_approval_requires_board ON public.timecard;
CREATE TRIGGER trg_timecard_insert_approval_requires_board
  BEFORE INSERT ON public.timecard
  FOR EACH ROW
  WHEN (NEW.status = 'approved')
  EXECUTE FUNCTION public.tg_timecard_approval_requires_board();

-- ---------------------------------------------------------------------------
-- 4. NO BACKFILL, NO REVALIDATION
-- ---------------------------------------------------------------------------
-- 52 of the 2,673 already-approved-or-paid timecards would not pass this rule
-- (17 filed at a home the board has the caregiver away from, 35 with no board
-- row at all that day). Not one of them is touched, flagged or reverted here.
-- They are history, some of it already paid, and rewriting settled payroll from
-- a rule invented afterwards would be a much worse fault than the one this
-- fixes. They stay exactly as they are and remain fully editable, rejectable,
-- payable and reversible.
--
-- ── VERIFY, against production, read-only ───────────────────────────────────
--   -- (a) The two triggers exist and are scoped to the transition:
--   --   select tgname, pg_get_triggerdef(oid) from pg_trigger
--   --    where tgrelid = 'public.timecard'::regclass and not tgisinternal;
--   --
--   -- (b) Nothing pending is blocked by it today (expect 0):
--   --   select count(*) from timecard t where t.status = 'pending'
--   --     and public.timecard_board_match(t.staff_id, t.facility_id, t.work_date) <> 'match';
--   --
--   -- (c) The incident card reads as the block it should have been:
--   --   select public.timecard_board_block_message(
--   --     'dbd6f694-61c1-4e96-a8f7-77ead3e1da0e'::uuid,   -- Shanice Downer
--   --     '33adb4fb-e4ef-465a-8483-41d81a08410a'::uuid,   -- #29 Legacy Lane Senior Living II
--   --     '2026-08-31'::date);
--   --
--   -- (d) An already-approved row still edits (expect no error, then roll back):
--   --   begin; update timecard set notes = notes where status = 'approved'; rollback;
--   --
--   -- (e) An already-paid row still reverts (expect no error, then roll back):
--   --   begin; update timecard set status = 'approved' where status = 'paid'; rollback;
-- ---------------------------------------------------------------------------

NOTIFY pgrst, 'reload schema';
