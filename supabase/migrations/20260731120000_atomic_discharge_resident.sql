-- ATOMIC DISCHARGE — discharge_resident rewritten as a single all-or-nothing RPC.
--
-- WHY: discharge was a PARTIAL operation. The old discharge_resident closed the
-- assignment, freed the bed and deactivated billing profiles, but it never:
--   • nulled resident.assigned_bed_id / assigned_room_id
--   • closed the open resident_stay row (17 departed residents still carry one)
--   • wrote resident_status_history (that table has 0 rows — nothing writes it)
--   • disarmed billing_profile.recurring_enabled (the flag recurring billing
--     actually keys off — deactivating status/billing_active is not the same
--     thing, so profiles stayed ARMED on departed residents)
--   • guarded the bed release: it blindly set bed.status='vacant' for any bed
--     with an active assignment for this resident, even when another live
--     resident still pointed at that bed (the double-assignment cases).
-- It also accepted a null/future discharge_date and any discharge_type string.
--
-- WHAT CHANGED IN SHAPE: the old signature took (…, p_bill_through, p_reason)
-- and MINTED THE FINAL INVOICE inline. Billing is now OUT of discharge. The
-- invoice sweep is preserved verbatim as its own function,
-- generate_discharge_final_invoices(), so it can be run as a separate, explicit
-- step. generate_discharge_final_invoice (singular — the protected billing
-- primitive) is NOT touched.
--
-- The old 5-arg overload is DROPPED, not left alongside: PostgREST cannot
-- resolve two same-named functions whose parameter sets both satisfy a 3-key
-- request body, and would start failing every discharge with
-- "Could not choose the best candidate function".
--
-- Idempotent: ADD COLUMN IF NOT EXISTS / DROP … IF EXISTS / CREATE OR REPLACE.
-- Safe to re-run.
--
-- AFTER MERGE: run  NOTIFY pgrst, 'reload schema';  (also issued at the bottom
-- of this file) so PostgREST picks up the new signature.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. resident_status_history — columns the discharge audit row needs
-- ─────────────────────────────────────────────────────────────────────────────
-- The table exists with (resident_id, previous_status, new_status, notes,
-- created_at) only. Discharge needs to record WHEN the person actually left,
-- WHY, and WHO recorded it. Added nullable so existing writers keep working.
ALTER TABLE public.resident_status_history
  ADD COLUMN IF NOT EXISTS discharge_date   date,
  ADD COLUMN IF NOT EXISTS discharge_type   text,
  ADD COLUMN IF NOT EXISTS changed_by       uuid,
  ADD COLUMN IF NOT EXISTS changed_by_email text,
  ADD COLUMN IF NOT EXISTS source           text;

COMMENT ON COLUMN public.resident_status_history.discharge_type IS
  'Discharge taxonomy (deceased|transferred|hospital|family|other|higher_level_of_care) — a SEPARATE vocabulary from resident.status.';
COMMENT ON COLUMN public.resident_status_history.source IS
  'What wrote the row, e.g. discharge_resident.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. LIVE RESIDENT STATUSES — the shared 'active' vs 'placed' helper
-- ─────────────────────────────────────────────────────────────────────────────
-- 'placed' is a LIVE in-house status, not a pipeline stage: those residents have
-- open stays, beds and active billing. Occupancy / census / vacancy code that
-- filters on status='active' alone silently drops them. This is the SQL half of
-- the shared definition; the TS half is LIVE_RESIDENT_STATUSES in
-- src/lib/residentStatus.js. Keep the two in sync.
CREATE OR REPLACE FUNCTION public.live_resident_statuses()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 PARALLEL SAFE
AS $function$
  SELECT ARRAY['active', 'placed']::text[];
$function$;

COMMENT ON FUNCTION public.live_resident_statuses() IS
  'Resident.status values that mean the resident is physically in-house. Use in every occupancy/census/vacancy filter. Mirrors LIVE_RESIDENT_STATUSES in src/lib/residentStatus.js.';

CREATE OR REPLACE FUNCTION public.is_live_resident_status(p_status text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 PARALLEL SAFE
AS $function$
  SELECT p_status = ANY (public.live_resident_statuses());
$function$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. FINAL-INVOICE SWEEP — lifted OUT of discharge_resident, unchanged logic
-- ─────────────────────────────────────────────────────────────────────────────
-- Byte-for-byte the same per-payer decision tree the old discharge_resident ran
-- inline (zero-rate / manual_only / calendar_based-prepaid skips, last billed
-- period_end + 1 as the start, month-by-month slicing to bill_through). Two
-- deliberate differences:
--
--   a) PROFILE SELECTION. The old loop read `status='active'` profiles — it ran
--      BEFORE deactivation, in the same transaction. Now that discharge closes
--      profiles first, that filter would match nothing, so this also picks up
--      profiles closed BY this discharge (end_date = p_discharge_date). It does
--      NOT sweep long-dead profiles, which could otherwise mint a surprise
--      catch-up invoice going back years.
--   b) RUN DATE is the Pacific calendar date, not UTC current_date (CLAUDE.md
--      rule 10 — bare current_date rolls forward after ~4pm PT).
--
-- generate_discharge_final_invoice (singular) is called, never modified.
CREATE OR REPLACE FUNCTION public.generate_discharge_final_invoices(
  p_resident_id    uuid,
  p_bill_through   date DEFAULT NULL,
  p_discharge_type text DEFAULT NULL,
  p_discharge_date date DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_res           resident%ROWTYPE;
  prof            billing_profile%ROWTYPE;
  v_al            payer_alias%ROWTYPE;
  v_today         date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
  v_discharge_dt  date;
  v_bill_through  date;
  v_last_billed   date;
  v_period_start  date;
  v_month         date;
  v_slice_start   date;
  v_slice_end     date;
  v_inv           jsonb;
  v_invoices      jsonb := '[]'::jsonb;
  v_skipped       jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_res FROM resident WHERE id = p_resident_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'generate_discharge_final_invoices: resident % not found', p_resident_id
      USING ERRCODE = 'P0002';
  END IF;

  v_discharge_dt := COALESCE(p_discharge_date, v_res.discharge_date);
  v_bill_through := COALESCE(p_bill_through, v_discharge_dt);
  IF v_bill_through IS NULL THEN
    RAISE EXCEPTION 'generate_discharge_final_invoices: no bill-through date (resident has no discharge_date and none was supplied)'
      USING ERRCODE = '22023';
  END IF;

  FOR prof IN
    SELECT * FROM billing_profile
     WHERE resident_id = p_resident_id
       AND COALESCE(is_soft_deleted, false) = false
       AND (status = 'active' OR (v_discharge_dt IS NOT NULL AND end_date = v_discharge_dt))
  LOOP
    SELECT * INTO v_al FROM payer_alias WHERE id = prof.payer_alias_id;

    IF COALESCE(prof.rate_amount, 0) <= 0 THEN
      v_skipped := v_skipped || jsonb_build_object('payer', prof.payer_name, 'reason', 'zero-rate (Charity/Subsidy)');
    ELSIF COALESCE(v_al.manual_only, false) THEN
      v_skipped := v_skipped || jsonb_build_object('payer', prof.payer_name, 'reason', 'manual_only payer');
    ELSIF COALESCE(v_al.billing_type, '') = 'calendar_based' OR COALESCE(v_al.prepaid, false) THEN
      v_skipped := v_skipped || jsonb_build_object('payer', prof.payer_name, 'reason', 'calendar_based/prepaid — billed in advance');
    ELSE
      SELECT max(period_end) INTO v_last_billed FROM accounting_invoice
        WHERE billing_profile_id = prof.id AND status <> 'void' AND period_end IS NOT NULL;
      v_period_start := COALESCE(v_last_billed + 1, prof.start_date);
      IF prof.start_date IS NOT NULL AND v_period_start < prof.start_date THEN
        v_period_start := prof.start_date;
      END IF;

      IF v_period_start IS NOT NULL AND v_period_start <= v_bill_through THEN
        v_month := date_trunc('month', v_period_start)::date;
        WHILE v_month <= v_bill_through LOOP
          v_slice_start := greatest(v_period_start, v_month);
          v_slice_end   := least(v_bill_through, (v_month + interval '1 month - 1 day')::date);
          IF v_slice_start <= v_slice_end THEN
            v_inv := generate_discharge_final_invoice(
              prof.id, v_slice_start, v_slice_end,
              COALESCE(p_discharge_type, v_res.discharge_type),
              v_today, v_discharge_dt
            );
            v_invoices := v_invoices || jsonb_build_object('payer', prof.payer_name, 'result', v_inv);
          END IF;
          v_month := (v_month + interval '1 month')::date;
        END LOOP;
      ELSE
        v_skipped := v_skipped || jsonb_build_object('payer', prof.payer_name, 'reason', 'nothing unbilled through bill_through');
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success',       true,
    'resident_id',   p_resident_id,
    'bill_through',  to_char(v_bill_through, 'YYYY-MM-DD'),
    'invoices',      v_invoices,
    'skipped',       v_skipped
  );
END;
$function$;

COMMENT ON FUNCTION public.generate_discharge_final_invoices(uuid, date, text, date) IS
  'Final-invoice sweep for a discharged resident. Separate, explicit step — discharge_resident does NOT call this.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. discharge_resident — one transaction, all of it or none of it
-- ─────────────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.discharge_resident(uuid, date, text, date, text);

CREATE OR REPLACE FUNCTION public.discharge_resident(
  p_resident_id    uuid,
  p_discharge_date date,
  p_discharge_type text,
  p_notes          text DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  -- Discharge taxonomy. NOT resident.status values — status lands on exactly
  -- 'deceased' or 'discharged'; this says where the person went.
  c_types CONSTANT text[] := ARRAY[
    'deceased', 'transferred', 'hospital', 'family', 'other', 'higher_level_of_care'
  ];

  v_res              resident%ROWTYPE;
  v_today            date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
  v_status           text;
  v_actor            uuid;
  v_actor_email      text;
  v_note             text;
  v_bed_ids          uuid[];
  v_bed_id           uuid;
  v_beds_released    int := 0;
  v_beds_kept        int := 0;
  v_kept_beds        jsonb := '[]'::jsonb;
  v_armed_profiles   uuid[];
  v_stays_closed     int := 0;
  v_assign_closed    int := 0;
  v_profiles_off     int := 0;
BEGIN
  -- ── Validation — every failure here RAISES, so the whole thing rolls back ──
  IF p_resident_id IS NULL THEN
    RAISE EXCEPTION 'discharge_resident: resident_id is required' USING ERRCODE = '22023';
  END IF;

  IF p_discharge_date IS NULL THEN
    RAISE EXCEPTION 'discharge_resident: discharge_date is required' USING ERRCODE = '22023';
  END IF;

  -- Pacific, not UTC: a UTC "today" is already tomorrow after ~4pm PT and would
  -- wave through a next-day discharge date (CLAUDE.md rule 10).
  IF p_discharge_date > v_today THEN
    RAISE EXCEPTION 'discharge_resident: discharge_date % is in the future (today is %)',
      to_char(p_discharge_date, 'YYYY-MM-DD'), to_char(v_today, 'YYYY-MM-DD')
      USING ERRCODE = '22023';
  END IF;

  IF p_discharge_type IS NULL OR NOT (p_discharge_type = ANY (c_types)) THEN
    RAISE EXCEPTION 'discharge_resident: invalid discharge_type %; must be one of %',
      COALESCE(quote_literal(p_discharge_type), 'NULL'), array_to_string(c_types, ', ')
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_res FROM resident WHERE id = p_resident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'discharge_resident: resident % not found', p_resident_id USING ERRCODE = 'P0002';
  END IF;

  IF v_res.status IN ('discharged', 'deceased') THEN
    RAISE EXCEPTION 'discharge_resident: resident % is already % (discharged %)',
      p_resident_id, v_res.status, COALESCE(to_char(v_res.discharge_date, 'YYYY-MM-DD'), 'date unknown')
      USING ERRCODE = '22023';
  END IF;

  v_status := CASE WHEN p_discharge_type = 'deceased' THEN 'deceased' ELSE 'discharged' END;

  -- Actor. auth.uid() is null under the service role / SQL editor; never let a
  -- missing JWT abort a discharge.
  BEGIN
    v_actor := auth.uid();
  EXCEPTION WHEN OTHERS THEN
    v_actor := NULL;
  END;
  v_actor_email := COALESCE(
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email',
    'system'
  );

  -- ── Beds this resident is on, BEFORE we clear the pointers ────────────────
  -- Both directions: the denormalized resident.assigned_bed_id AND the active
  -- Assignment rows (Assignment is the source of truth — CLAUDE.md rule 1 —
  -- but the denormalized copy is what the double-assignment cleanup was about).
  SELECT array_agg(DISTINCT b) INTO v_bed_ids
  FROM (
    SELECT v_res.assigned_bed_id AS b WHERE v_res.assigned_bed_id IS NOT NULL
    UNION
    SELECT a.bed_id FROM assignment a
     WHERE a.resident_id = p_resident_id AND a.status = 'active' AND a.bed_id IS NOT NULL
  ) s;

  -- ── 1. Resident ───────────────────────────────────────────────────────────
  -- assigned_facility_id is KEPT on purpose: it is the historical record of
  -- where they were, and reports key off it after discharge.
  UPDATE resident
     SET status           = v_status,
         discharge_date   = p_discharge_date,
         discharge_type   = p_discharge_type,
         discharge_reason = COALESCE(p_notes, discharge_reason),
         assigned_bed_id  = NULL,
         assigned_room_id = NULL,
         updated_at       = now()
   WHERE id = p_resident_id;

  -- ── 2. Stay ───────────────────────────────────────────────────────────────
  -- Closes every open stay. is_current is cleared in the same statement — the
  -- chk_current_not_discharged constraint forbids is_current with a
  -- discharge_date, so dating the row without clearing the flag would abort.
  UPDATE resident_stay
     SET discharge_date   = p_discharge_date,
         discharge_reason = COALESCE(discharge_reason, p_notes),
         is_current       = false,
         updated_at       = now()
   WHERE resident_id = p_resident_id
     AND discharge_date IS NULL;
  GET DIAGNOSTICS v_stays_closed = ROW_COUNT;

  -- ── 2b. Assignment ────────────────────────────────────────────────────────
  -- Not in the original spec list, but non-negotiable: Assignment is the source
  -- of truth for placement, so leaving it 'active' would keep the resident on
  -- the roster and the bed booked no matter what bed.status says. The outgoing
  -- function already did this; dropping it would be a regression.
  UPDATE assignment
     SET end_date   = p_discharge_date,
         status     = 'completed',
         updated_at = now()
   WHERE resident_id = p_resident_id AND status = 'active';
  GET DIAGNOSTICS v_assign_closed = ROW_COUNT;

  -- ── 3. Bed release — ONLY when nobody live is left on it ───────────────────
  FOREACH v_bed_id IN ARRAY COALESCE(v_bed_ids, ARRAY[]::uuid[])
  LOOP
    IF EXISTS (
         SELECT 1 FROM resident r2
          WHERE r2.id <> p_resident_id
            AND r2.assigned_bed_id = v_bed_id
            AND r2.status = ANY (public.live_resident_statuses())
       )
       OR EXISTS (
         SELECT 1 FROM assignment a2
          WHERE a2.bed_id = v_bed_id
            AND a2.resident_id <> p_resident_id
            AND a2.status = 'active'
       )
    THEN
      -- Somebody else is living there (one of the double-assigned beds).
      -- Leave bed.status exactly as it is.
      v_beds_kept := v_beds_kept + 1;
      v_kept_beds := v_kept_beds || jsonb_build_object('bed_id', v_bed_id, 'reason', 'another live resident is on this bed');
    ELSE
      UPDATE bed SET status = 'vacant', updated_at = now()
       WHERE id = v_bed_id AND status IS DISTINCT FROM 'vacant';
      v_beds_released := v_beds_released + 1;
    END IF;
  END LOOP;

  -- ── 4. Disarm recurring billing ───────────────────────────────────────────
  -- recurring_enabled is the flag recurring billing actually reads. Captured
  -- first because RETURNING reports post-update values.
  v_note := 'Recurring disarmed on discharge ' || to_char(p_discharge_date, 'YYYY-MM-DD');

  SELECT array_agg(id) INTO v_armed_profiles
    FROM billing_profile
   WHERE resident_id = p_resident_id AND recurring_enabled = true;
  v_profiles_off := COALESCE(array_length(v_armed_profiles, 1), 0);

  UPDATE billing_profile bp
     SET recurring_enabled = false,
         -- Keep the rest of the outgoing function's deactivation: recurring
         -- billing is not the only thing that reads a profile as live.
         billing_active    = false,
         status            = 'inactive',
         end_date          = COALESCE(bp.end_date, p_discharge_date),
         notes             = CASE
                               WHEN bp.recurring_enabled IS NOT TRUE THEN bp.notes
                               WHEN COALESCE(bp.notes, '') = '' THEN v_note
                               ELSE bp.notes || E'\n' || v_note
                             END,
         updated_at        = now()
   WHERE bp.resident_id = p_resident_id
     AND (bp.recurring_enabled = true OR bp.status = 'active');

  -- ── 5. Audit row ──────────────────────────────────────────────────────────
  INSERT INTO resident_status_history (
    resident_id, previous_status, new_status,
    discharge_date, discharge_type, changed_by, changed_by_email, notes, source
  ) VALUES (
    p_resident_id, v_res.status, v_status,
    p_discharge_date, p_discharge_type, v_actor, v_actor_email, p_notes, 'discharge_resident'
  );

  -- ── 6. What actually changed ──────────────────────────────────────────────
  RETURN jsonb_build_object(
    'success',            true,
    'resident_id',        p_resident_id,
    'previous_status',    v_res.status,
    'status_set',         v_status,
    'discharge_date',     to_char(p_discharge_date, 'YYYY-MM-DD'),
    'discharge_type',     p_discharge_type,
    'bed_released',       v_beds_released > 0,
    'beds_released',      v_beds_released,
    'beds_kept_occupied', v_beds_kept,
    'beds_kept_detail',   v_kept_beds,
    'stays_closed',       v_stays_closed,
    'profiles_disarmed',  v_profiles_off,
    'assignments_closed', v_assign_closed
  );
END;
$function$;

COMMENT ON FUNCTION public.discharge_resident(uuid, date, text, text) IS
  'Atomic discharge: resident status/discharge fields + bed & room pointers, resident_stay closure, assignment closure, guarded bed release, recurring-billing disarm, and a resident_status_history audit row — all in one transaction. Does NOT generate the final invoice; run generate_discharge_final_invoices() as a separate explicit step.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Grants — SECURITY DEFINER, so keep anon out
-- ─────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.discharge_resident(uuid, date, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.generate_discharge_final_invoices(uuid, date, text, date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.discharge_resident(uuid, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.generate_discharge_final_invoices(uuid, date, text, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.live_resident_statuses() TO authenticated, service_role, anon;
GRANT EXECUTE ON FUNCTION public.is_live_resident_status(text) TO authenticated, service_role, anon;

-- PostgREST caches the function signature list; without this the new 4-arg
-- discharge_resident 404s until the next schema reload.
NOTIFY pgrst, 'reload schema';
