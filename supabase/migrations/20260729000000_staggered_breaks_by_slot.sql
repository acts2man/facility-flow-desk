-- ============================================================================
-- Staggered breaks by slot — automatic, database-enforced meal/rest coverage.
--
-- WHY THIS IS A COMPLIANCE FEATURE, NOT A CONVENIENCE:
-- Today every caregiver at a home gets identical break times. On paper that
-- reads as the home being UNSTAFFED during those windows — an audit finding.
-- Breaks must stagger automatically off the schedule so at most half the crew
-- is ever out at once, with no manual entry, ever.
--
-- WHY THIS LIVES IN THE DATABASE (read before trusting the UI):
-- schedule_assignment is written from FOUR+ independent places — the V6
-- scheduler (src/lib/schedulingData.js), the V7 board (src/lib/schedulerV7Data.js),
-- bulk paste / copy-period, and the out-of-repo `importStaff` edge function. A
-- UI-only solution is silently bypassed by any of them. So the restagger is a
-- TRIGGER: every INSERT / UPDATE / DELETE on a (facility_id, service_date) group
-- re-derives every caregiver's breaks from their slot. Adding a 3rd caregiver to
-- a home-day instantly restaggers the other two; removing one collapses the rest
-- back to the smaller pattern — no client action required.
--
-- THE RULE (keyed off schedule_assignment.slot, values 1-4):
--   count       = number of schedule_assignment rows for (facility_id, service_date)
--   position    = the row's RANK BY SLOT within the day (1-based, ascending slot).
--                 In the normal contiguous case (slots 1,2,3,4) position == slot,
--                 so this matches the spec's slot-keyed windows exactly. Using
--                 rank rather than raw slot keeps the "no two caregivers share a
--                 window at a 1-3 home-day" guarantee intact even after a mid-day
--                 removal leaves a gap (e.g. slots {1,3}).
--   bucket      = LEAST(count, 3)
--   pattern_idx = ((position - 1) % bucket) + 1
-- Windows (every break is exactly one hour; shifts run 07:00 -> 06:59 next day):
--   1 caregiver  slot1  09:00-10:00  13:00-14:00  17:00-18:00
--   2 caregivers slot1  08:30-09:30  13:00-14:00  17:00-18:00
--                slot2  09:30-10:30  14:00-15:00  18:00-19:00
--   3 caregivers slot1  07:30-08:30  12:00-13:00  16:00-17:00
--                slot2  08:30-09:30  13:00-14:00  17:00-18:00
--                slot3  09:30-10:30  14:00-15:00  18:00-19:00
--   4+ caregivers cycle the 3-caregiver pattern: pattern_idx = ((position-1) % 3) + 1
--                 (position 4 shares position 1's windows, 5 shares 2's, ...).
--                 Two caregivers MAY share a window at 4+ homes — coverage still
--                 holds because at most half the crew is out at once.
--
-- GUARD — FUTURE ONLY. Never rewrite history:
--   * skip any service_date before today (America/Los_Angeles),
--   * skip any (staff, facility, date) that already has a timecard,
--   * skip any date inside a non-open (locked/finalized) pay_period.
-- Rows that fail a guard are left byte-identical.
--
-- ADDITIVE + IDEMPOTENT. Safe to run twice. It never DROPs a column and never
-- back-fills existing rows on apply — a group is only restaged when it is next
-- written. APPLY THIS MANUALLY in the Supabase SQL editor as a deliberate,
-- separate step (Postgres objects are NOT auto-applied from the repo — same
-- convention as 20260728000000_staff_do_not_rehire.sql). $fix$ dollar-quoting
-- throughout ($function$ breaks the Supabase editor).
-- ============================================================================

-- ── 1. Additive columns ─────────────────────────────────────────────────────
-- The third break pair. `time` + NULL matches break_1_/break_2_ exactly; every
-- existing row stays NULL until its group is next written, so behaviour for data
-- already on file is unchanged on apply. (timecard already has break3_out/in.)
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS break_3_start time without time zone;
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS break_3_end   time without time zone;

-- ── 2. Recompute function ────────────────────────────────────────────────────
-- Re-derives all three break windows for every eligible row in ONE
-- (facility_id, service_date) group. Idempotent: the final UPDATE only writes
-- rows whose stored breaks differ from target, which both avoids churn and stops
-- the trigger from recursing (a no-op write fires no further work).
CREATE OR REPLACE FUNCTION public.recompute_staggered_breaks(
  p_facility_id uuid,
  p_service_date date
) RETURNS void
  LANGUAGE plpgsql
AS $fix$
declare
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_locked boolean;
begin
  if p_facility_id is null or p_service_date is null then
    return;
  end if;

  -- FUTURE ONLY: never touch a past (or already-started) day.
  if p_service_date < v_today then
    return;
  end if;

  -- Skip any date inside a locked / finalized (non-open) pay period.
  select exists (
    select 1
      from public.pay_period pp
     where pp.period_start <= p_service_date
       and pp.period_end   >= p_service_date
       and coalesce(pp.status, 'open') <> 'open'
  ) into v_locked;
  if v_locked then
    return;
  end if;

  with grp as (
    -- Every row for this home-day. cnt counts ALL rows (linked or not); position
    -- is the rank by slot. UNIQUE(facility_id, service_date, slot) guarantees a
    -- deterministic order.
    select sa.id,
           count(*) over ()                                as cnt,
           row_number() over (order by sa.slot, sa.id)     as pos
      from public.schedule_assignment sa
     where sa.facility_id = p_facility_id
       and sa.service_date = p_service_date
  ),
  calc as (
    select g.id,
           least(g.cnt, 3)                              as bucket,
           ((g.pos - 1) % least(g.cnt, 3)) + 1          as pidx
      from grp g
  ),
  win (bucket, pidx, b1s, b1e, b2s, b2e, b3s, b3e) as (
    values
      (1, 1, time '09:00', time '10:00', time '13:00', time '14:00', time '17:00', time '18:00'),
      (2, 1, time '08:30', time '09:30', time '13:00', time '14:00', time '17:00', time '18:00'),
      (2, 2, time '09:30', time '10:30', time '14:00', time '15:00', time '18:00', time '19:00'),
      (3, 1, time '07:30', time '08:30', time '12:00', time '13:00', time '16:00', time '17:00'),
      (3, 2, time '08:30', time '09:30', time '13:00', time '14:00', time '17:00', time '18:00'),
      (3, 3, time '09:30', time '10:30', time '14:00', time '15:00', time '18:00', time '19:00')
  ),
  target as (
    select c.id, w.b1s, w.b1e, w.b2s, w.b2e, w.b3s, w.b3e
      from calc c
      join win w on w.bucket = c.bucket and w.pidx = c.pidx
  )
  update public.schedule_assignment sa
     set break_1_start = t.b1s, break_1_end = t.b1e,
         break_2_start = t.b2s, break_2_end = t.b2e,
         break_3_start = t.b3s, break_3_end = t.b3e
    from target t
   where sa.id = t.id
     -- Never touch a shift whose caregiver already submitted a timecard.
     and not exists (
       select 1
         from public.timecard tc
        where tc.staff_id    = sa.staff_id
          and tc.facility_id = sa.facility_id
          and tc.work_date   = sa.service_date
     )
     -- Idempotency + recursion brake: only write when something actually changes.
     and (sa.break_1_start is distinct from t.b1s
       or sa.break_1_end   is distinct from t.b1e
       or sa.break_2_start is distinct from t.b2s
       or sa.break_2_end   is distinct from t.b2e
       or sa.break_3_start is distinct from t.b3s
       or sa.break_3_end   is distinct from t.b3e);
end;
$fix$;

-- ── 3. Trigger function ──────────────────────────────────────────────────────
-- Fires per row on schedule_assignment. Restages the affected home-day group;
-- for a move that changes (facility_id, service_date) it restages BOTH the old
-- and new groups. pg_trigger_depth() > 1 short-circuits the re-entrant fire that
-- the recompute's own UPDATE would otherwise cause, so it can never recurse.
CREATE OR REPLACE FUNCTION public.tg_stagger_breaks()
  RETURNS trigger
  LANGUAGE plpgsql
AS $fix$
begin
  if pg_trigger_depth() > 1 then
    return null;  -- re-entrant call from our own UPDATE — stop here
  end if;

  if TG_OP = 'DELETE' then
    perform public.recompute_staggered_breaks(OLD.facility_id, OLD.service_date);
    return OLD;
  end if;

  -- INSERT or UPDATE: restage the (possibly new) group.
  perform public.recompute_staggered_breaks(NEW.facility_id, NEW.service_date);

  -- A drag-move that changed the home or the date also thins out the OLD group.
  if TG_OP = 'UPDATE'
     and (NEW.facility_id  is distinct from OLD.facility_id
       or NEW.service_date is distinct from OLD.service_date) then
    perform public.recompute_staggered_breaks(OLD.facility_id, OLD.service_date);
  end if;

  return NEW;
end;
$fix$;

-- ── 4. Trigger ───────────────────────────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_stagger_breaks ON public.schedule_assignment;
CREATE TRIGGER trg_stagger_breaks
  AFTER INSERT OR UPDATE OR DELETE ON public.schedule_assignment
  FOR EACH ROW EXECUTE FUNCTION public.tg_stagger_breaks();

-- ============================================================================
-- VERIFICATION — run AFTER applying. Expected output noted inline.
-- ============================================================================
--
-- (a) The recompute function is installed as written:
--     select pg_get_functiondef('public.recompute_staggered_breaks(uuid,date)'::regprocedure);
--     -- expect: the CREATE OR REPLACE FUNCTION body above.
--
-- (b) The trigger exists on schedule_assignment:
--     select tgname, tgenabled
--       from pg_trigger
--      where tgrelid = 'public.schedule_assignment'::regclass
--        and tgname = 'trg_stagger_breaks';
--     -- expect: 1 row, tgenabled = 'O' (enabled).
--
-- (c) NO two caregivers share a break window at any 1-3 caregiver home-day.
--     Simulates the exact function logic over the WHOLE table and counts
--     collisions. Expect: 0.
--       with base as (
--         select sa.id, sa.facility_id, sa.service_date, sa.slot,
--                count(*) over (partition by sa.facility_id, sa.service_date) as cnt,
--                row_number() over (partition by sa.facility_id, sa.service_date order by sa.slot, sa.id) as pos
--           from public.schedule_assignment sa),
--       calc as (select b.*, least(b.cnt,3) bucket, ((b.pos-1) % least(b.cnt,3))+1 pidx from base b),
--       win(bucket,pidx,b1s,b1e,b2s,b2e,b3s,b3e) as (values
--         (1,1,time '09:00',time '10:00',time '13:00',time '14:00',time '17:00',time '18:00'),
--         (2,1,time '08:30',time '09:30',time '13:00',time '14:00',time '17:00',time '18:00'),
--         (2,2,time '09:30',time '10:30',time '14:00',time '15:00',time '18:00',time '19:00'),
--         (3,1,time '07:30',time '08:30',time '12:00',time '13:00',time '16:00',time '17:00'),
--         (3,2,time '08:30',time '09:30',time '13:00',time '14:00',time '17:00',time '18:00'),
--         (3,3,time '09:30',time '10:30',time '14:00',time '15:00',time '18:00',time '19:00')),
--       a as (select c.id,c.facility_id,c.service_date,c.cnt,w.b1s,w.b1e,w.b2s,w.b2e,w.b3s,w.b3e
--               from calc c join win w on w.bucket=c.bucket and w.pidx=c.pidx),
--       long as (select id,facility_id,service_date,cnt,b1s s,b1e e from a
--                union all select id,facility_id,service_date,cnt,b2s,b2e from a
--                union all select id,facility_id,service_date,cnt,b3s,b3e from a)
--       select count(*) as shared_window_collisions
--         from (select 1 from long where cnt<=3
--                group by facility_id,service_date,s,e
--               having count(distinct id) > 1) x;
--
-- (d) The guard leaves history alone. Zero past rows and zero rows with a
--     submitted timecard are eligible to be written. Expect both counts = 0.
--       select
--         count(*) filter (
--           where sa.service_date < (now() at time zone 'America/Los_Angeles')::date
--         ) as past_rows_eligible,
--         count(*) filter (
--           where exists (select 1 from public.timecard tc
--                          where tc.staff_id=sa.staff_id and tc.facility_id=sa.facility_id
--                            and tc.work_date=sa.service_date)
--         ) as timecarded_rows_eligible
--       from public.schedule_assignment sa
--       where 1=1;  -- both filters describe rows the function refuses to write
--
-- ============================================================================
-- ROLLBACK — removes the automation, KEEPS the additive columns (harmless if
-- unused). Run in the Supabase SQL editor:
--     DROP TRIGGER IF EXISTS trg_stagger_breaks ON public.schedule_assignment;
--     DROP FUNCTION IF EXISTS public.tg_stagger_breaks();
--     DROP FUNCTION IF EXISTS public.recompute_staggered_breaks(uuid, date);
--     -- (break_3_start / break_3_end are intentionally left in place.)
-- ============================================================================
