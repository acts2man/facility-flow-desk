-- Permanent "DO NOT REHIRE" flag on staff — a HARD block, not a warning.
--
-- BUSINESS RULE: once a staff member is flagged, they can never be scheduled,
-- can never be reactivated, and never appear in a staff picker. This is
-- deliberately harder to undo than an ordinary status change.
--
-- WHY THIS LIVES IN THE DATABASE (read this before trusting the UI):
-- UI checks can be bypassed — a stale client, a direct PostgREST call, or the
-- out-of-repo `importStaff` edge function can all write rows the React app would
-- have blocked. So the DATABASE is the last line of defense. This migration adds
-- two BEFORE triggers that raise, independent of any client:
--   1. schedule_assignment  → cannot (re)schedule a flagged staff member
--   2. staff                → cannot reactivate a flagged staff member
--
-- ADDITIVE + IDEMPOTENT. Safe to re-run and safe on a fresh build. It NEVER
-- deletes or rewrites existing schedule_assignment rows — a flagged person's
-- historical/future shifts are left exactly as they are (report them, don't
-- purge them). It only blocks NEW scheduling and reactivation going forward.
--
-- APPLY THIS MANUALLY in the Supabase SQL editor before publishing the frontend
-- (Postgres objects are NOT auto-applied from the repo — same convention as
-- 20260727000000_timecard_double_shift_pay.sql). $fix$ dollar-quoting per repo
-- convention ($function$ breaks the Supabase editor).

-- ── 1. Additive columns on staff ────────────────────────────────────────────
-- do_not_rehire: the permanent flag. NOT NULL DEFAULT false backfills every
--   existing staff row to "not flagged", so behaviour for everyone already on
--   file is byte-identical to today.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS do_not_rehire boolean NOT NULL DEFAULT false;

-- Provenance of the flag — required reason, who set it, and when. Captured so
-- the profile banner can show "who + when + why". Nullable because they only
-- carry a value once the flag is set.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS do_not_rehire_reason text;

ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS do_not_rehire_by uuid;

ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS do_not_rehire_at timestamptz;

-- Make the backfill intent unmistakable (harmless no-op on a fresh apply — the
-- NOT NULL DEFAULT already stamped false onto existing rows).
UPDATE public.staff SET do_not_rehire = false WHERE do_not_rehire IS NULL;

-- Partial index so "list all flagged staff" (Staff Directory filter) and the
-- trigger EXISTS checks stay cheap even as the staff table grows. Only the
-- (few) flagged rows are indexed.
CREATE INDEX IF NOT EXISTS idx_staff_do_not_rehire
  ON public.staff (id) WHERE do_not_rehire = true;

-- ── 2. schedule_assignment guard — the important one ─────────────────────────
-- Raises if a row would (re)schedule a DO-NOT-REHIRE staff member.
--
--   INSERT: block whenever the new row links a flagged staff_id. Covers single
--     add, drag-assign, paste, copy-week/copy-last-period, and the out-of-repo
--     import path — every INSERT, no matter which client produced it.
--   UPDATE: block only when the row is being (re)scheduled onto a flagged staff
--     member — i.e. a SCHEDULING-DEFINING field changes (staff_id, service_date,
--     facility_id, slot). This deliberately does NOT fire on pure lifecycle
--     updates (publish/status flips, shift-time corrections, notes, ack) of a
--     flagged person's PRE-EXISTING rows, so "publish week" over historical data
--     keeps working and existing schedule data is never disturbed. Re-pointing a
--     cell TO a flagged member (reassign / relink switchboard / drag-move) has a
--     changed staff_id and IS blocked.
--
-- Unlinked rows (staff_id IS NULL — raw spreadsheet names) are never affected.
--
-- DELETE IS DELIBERATELY NOT GUARDED. The trigger fires on INSERT and UPDATE
-- only. Flagging a staff member never removes their existing shifts — a human
-- pulls them off the board by hand — so a DELETE of a flagged person's row must
-- ALWAYS succeed. Do not add DELETE to this trigger, or the rows can never be
-- cleaned up.
CREATE OR REPLACE FUNCTION public.block_schedule_for_do_not_rehire()
 RETURNS trigger
 LANGUAGE plpgsql
AS $fix$
declare
  v_flagged   boolean;
  v_name      text;
  v_reschedule boolean;
begin
  -- No linked staff → nothing to guard (unlinked spreadsheet name).
  if NEW.staff_id is null then
    return NEW;
  end if;

  if TG_OP = 'UPDATE' then
    -- Only a genuine (re)scheduling change is blocked; lifecycle-only updates on
    -- an existing row pass through untouched.
    v_reschedule :=
         (NEW.staff_id    is distinct from OLD.staff_id)
      or (NEW.service_date is distinct from OLD.service_date)
      or (NEW.facility_id  is distinct from OLD.facility_id)
      or (NEW.slot         is distinct from OLD.slot);
    if not v_reschedule then
      return NEW;
    end if;
  end if;

  select s.do_not_rehire, nullif(trim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,'')), '')
    into v_flagged, v_name
    from public.staff s
   where s.id = NEW.staff_id;

  if coalesce(v_flagged, false) = true then
    raise exception
      'DO NOT REHIRE: % (staff %) is permanently flagged and cannot be scheduled. Clear the DO NOT REHIRE flag on their staff profile first.',
      coalesce(v_name, 'This staff member'), NEW.staff_id
      using errcode = 'check_violation';
  end if;

  return NEW;
end;
$fix$;

drop trigger if exists trg_block_schedule_do_not_rehire on public.schedule_assignment;
CREATE TRIGGER trg_block_schedule_do_not_rehire
  BEFORE INSERT OR UPDATE ON public.schedule_assignment
  FOR EACH ROW EXECUTE FUNCTION public.block_schedule_for_do_not_rehire();

-- ── 3. staff reactivation guard ──────────────────────────────────────────────
-- Prevents flipping a flagged staff member back to an active-ish status while
-- the flag is still set. This is the backstop for the out-of-repo importStaff
-- edge function and any direct write — the React "reactivation blocked" message
-- is the friendly layer; this is the one that cannot be bypassed.
--
-- ALLOWED (never blocked):
--   • Setting the flag (OLD.do_not_rehire=false → NEW=true), which also sets
--     status='inactive' in the same UPDATE.
--   • Clearing the flag (OLD=true → NEW=false); status may then change freely.
--   • Any status change while the flag is NOT set (ordinary staff, unchanged
--     behaviour).
-- BLOCKED: OLD=true AND NEW=true (flag stays set) AND status moves to anything
--   other than 'inactive'/'terminated' (i.e. an attempted reactivation).
CREATE OR REPLACE FUNCTION public.block_reactivate_do_not_rehire()
 RETURNS trigger
 LANGUAGE plpgsql
AS $fix$
declare
  v_name text;
begin
  if coalesce(OLD.do_not_rehire, false) = true
     and coalesce(NEW.do_not_rehire, false) = true
     and (NEW.status is distinct from OLD.status)
     and coalesce(NEW.status, '') not in ('inactive', 'terminated') then
    v_name := nullif(trim(coalesce(OLD.first_name,'') || ' ' || coalesce(OLD.last_name,'')), '');
    raise exception
      'DO NOT REHIRE: % (staff %) is permanently flagged and cannot be reactivated. Clear the DO NOT REHIRE flag first.',
      coalesce(v_name, 'This staff member'), OLD.id
      using errcode = 'check_violation';
  end if;
  return NEW;
end;
$fix$;

drop trigger if exists trg_block_reactivate_do_not_rehire on public.staff;
CREATE TRIGGER trg_block_reactivate_do_not_rehire
  BEFORE UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.block_reactivate_do_not_rehire();
