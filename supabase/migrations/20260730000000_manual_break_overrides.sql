-- ============================================================================
-- Manual break overrides — let a deliberate hand-set break survive the
-- auto-stagger trigger.
--
-- CONTEXT: 20260729000000_staggered_breaks_by_slot.sql added an AFTER
-- INSERT/UPDATE/DELETE trigger that recomputes every caregiver's breaks from
-- their slot. Any manual break edit is itself an UPDATE, so the trigger would
-- immediately overwrite it — which is why that migration correctly made the
-- per-cell editor read-only rather than ship a field that silently discards
-- input. But schedulers genuinely need to move ONE person's break (a medical
-- appointment, a resident crisis, a shift swap). That must be possible and it
-- must stick.
--
-- THIS MIGRATION: a per-row "pin". A row flagged breaks_manual = true is SKIPPED
-- by recompute_staggered_breaks, so its hand-set windows persist. Everything
-- else about the function and its guards (future-only, timecard, locked period,
-- pg_trigger_depth recursion brake, idempotent write) is unchanged. Crucially,
-- the pin is PER ROW: when the caregiver count for a home-day changes, the
-- NON-manual rows still restagger normally around the pinned one — a manual
-- override never freezes the whole home-day.
--
-- The collision guard (a manual window may not overlap another caregiver's break
-- at a 1-3 caregiver home-day) is enforced at SAVE TIME in the app, at the one
-- and only writer of these columns (the per-cell editor). It is intentionally
-- not duplicated as a DB trigger here — unlike the stagger itself, manual
-- overrides are never written by the bulk/import paths.
--
-- ADDITIVE + IDEMPOTENT. Safe to run twice. Never drops a column, never
-- back-fills. Depends on 20260729000000 having been applied first (it references
-- break_3_* and replaces recompute_staggered_breaks). APPLY MANUALLY in the
-- Supabase SQL editor as a deliberate, separate step. $fix$ dollar-quoting
-- throughout ($function$ breaks the Supabase editor).
-- ============================================================================

-- ── 1. Additive columns ─────────────────────────────────────────────────────
-- breaks_manual: the pin. NOT NULL DEFAULT false backfills every existing row to
--   "auto", so behaviour for data already on file is byte-identical on apply.
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS breaks_manual boolean NOT NULL DEFAULT false;
-- Provenance — required reason, who set it, and when (for the chip badge + the
-- override review). Nullable: only carry a value once a row is pinned.
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS breaks_manual_reason text;
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS breaks_manual_by uuid;
ALTER TABLE public.schedule_assignment
  ADD COLUMN IF NOT EXISTS breaks_manual_at timestamptz;

-- Partial index so "list future manual overrides" (the review filter) and the
-- recompute skip stay cheap. Only the (few) pinned rows are indexed.
CREATE INDEX IF NOT EXISTS idx_schedule_assignment_breaks_manual
  ON public.schedule_assignment (facility_id, service_date)
  WHERE breaks_manual = true;

-- ── 2. Recompute function — identical to 20260729000000 except it SKIPS pinned
--       rows. The only change is the added `sa.breaks_manual is not true` guard
--       on the UPDATE. Because count/position are still computed over ALL rows,
--       the non-manual rows restage around the pinned one when the count changes.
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
    -- Every row for this home-day. cnt counts ALL rows (manual + auto, linked or
    -- not) so a pinned caregiver still counts toward the crew size; position is
    -- the rank by slot. UNIQUE(facility_id, service_date, slot) makes it stable.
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
     -- Do NOT overwrite a deliberately pinned row.
     and sa.breaks_manual is not true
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

-- The trigger (trg_stagger_breaks) from 20260729000000 is UNCHANGED — it already
-- fires AFTER INSERT/UPDATE/DELETE and calls recompute_staggered_breaks, which we
-- just replaced in place. No trigger DDL is needed. (Setting breaks_manual=false
-- to "Reset to auto" is an ordinary UPDATE, so it fires the trigger and the row
-- restages automatically.)

-- ============================================================================
-- VERIFICATION — run AFTER applying. Expected output noted inline.
-- ============================================================================
--
-- (a) The recompute function now carries the skip clause:
--     select pg_get_functiondef('public.recompute_staggered_breaks(uuid,date)'::regprocedure);
--     -- expect: the body above, including `and sa.breaks_manual is not true`.
--
-- (b) The four columns exist:
--     select column_name, data_type, is_nullable, column_default
--       from information_schema.columns
--      where table_schema='public' and table_name='schedule_assignment'
--        and column_name like 'breaks_manual%'
--      order by column_name;
--     -- expect: breaks_manual (boolean, NO, false), _at (timestamptz, YES),
--     --         _by (uuid, YES), _reason (text, YES).
--
-- (c) No two caregivers share a break window at a 1-3 caregiver home-day —
--     EXCLUDING manually-pinned rows (they are allowed to deviate, and sharing
--     is permitted at 4+ homes anyway). Simulates the function logic across the
--     WHOLE table. Expect: 0.
--       with base as (
--         select sa.id, sa.facility_id, sa.service_date, sa.slot, sa.breaks_manual,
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
--       -- pinned rows keep their STORED windows; auto rows take the computed ones
--       a as (select b.id,b.facility_id,b.service_date,b.cnt,
--                    case when b.breaks_manual then s.break_1_start else w.b1s end b1s,
--                    case when b.breaks_manual then s.break_1_end   else w.b1e end b1e,
--                    case when b.breaks_manual then s.break_2_start else w.b2s end b2s,
--                    case when b.breaks_manual then s.break_2_end   else w.b2e end b2e,
--                    case when b.breaks_manual then s.break_3_start else w.b3s end b3s,
--                    case when b.breaks_manual then s.break_3_end   else w.b3e end b3e
--               from base b
--               join calc c on c.id=b.id
--               join win w on w.bucket=c.bucket and w.pidx=c.pidx
--               join public.schedule_assignment s on s.id=b.id),
--       long as (select id,facility_id,service_date,cnt,b1s s,b1e e from a
--                union all select id,facility_id,service_date,cnt,b2s,b2e from a
--                union all select id,facility_id,service_date,cnt,b3s,b3e from a)
--       select count(*) as shared_window_collisions
--         from (select 1 from long where cnt<=3 and s is not null and e is not null
--                group by facility_id,service_date,s,e
--               having count(distinct id) > 1) x;
--
-- (d) The guard still leaves history alone (unchanged from 20260729000000):
--     zero past rows and zero timecarded rows are ever written. Expect both = 0.
--       select
--         count(*) filter (where sa.service_date < (now() at time zone 'America/Los_Angeles')::date) as past_rows_eligible,
--         count(*) filter (where exists (select 1 from public.timecard tc
--                          where tc.staff_id=sa.staff_id and tc.facility_id=sa.facility_id
--                            and tc.work_date=sa.service_date)) as timecarded_rows_eligible
--       from public.schedule_assignment sa;
--
-- ============================================================================
-- ROLLBACK — removes the skip (reverts recompute to the 20260729000000 body) and
-- the columns. Run in the Supabase SQL editor. NOTE: after rollback, any pinned
-- windows will be restaged to the auto pattern the next time their home-day is
-- written.
--     -- 1) drop the columns (also drops the partial index):
--     ALTER TABLE public.schedule_assignment
--       DROP COLUMN IF EXISTS breaks_manual,
--       DROP COLUMN IF EXISTS breaks_manual_reason,
--       DROP COLUMN IF EXISTS breaks_manual_by,
--       DROP COLUMN IF EXISTS breaks_manual_at;
--     -- 2) re-apply 20260729000000's recompute_staggered_breaks body (the version
--     --    WITHOUT the `and sa.breaks_manual is not true` line) so it no longer
--     --    references the dropped column.
-- ============================================================================
