-- ============================================================================
-- The pay rate gets ONE definition, and the preview reads it.
--
-- ── THE REPORT ──────────────────────────────────────────────────────────────
-- Shanice Bryan started 09/09. Her $160 was entered on 09/15 — on her ROLE
-- ASSIGNMENT at #20 Abounding Peace Elderly Care II, which is where the office
-- enters a rate. For a week the payout preview said "missing pay rate" and
-- priced her days to nothing, while the Payments screen's Outstanding list
-- priced her correctly at $160. The owner believed the rate had been saved,
-- because it had been. Two screens, one worker, two answers.
--
-- ── WHY ─────────────────────────────────────────────────────────────────────
-- The two functions resolved the rate differently, and had since they were
-- written:
--
--   get_outstanding_payouts   COALESCE(<aggregated sra.pay_rate for that
--                             staff+home>, staff.pay_rate)
--   get_period_payout_preview staff.pay_rate ALONE
--                             (`base` selected `st.pay_rate as r`)
--
-- A worker whose rate lives only on a role assignment therefore reads as
-- rate_missing with a NULL gross on the preview, and prices correctly on
-- Outstanding. Live today (2026-09-19): 131 active staff_role_assignment rows,
-- 53 of them carrying a pay_rate. Every one of those 53 is a rate the preview
-- could not see.
--
-- ── ⚠️ WHY THE AGGREGATION IS NOT OPTIONAL ──────────────────────────────────
-- staff_role_assignment has DUPLICATE ACTIVE ROWS for the same (worker, home):
-- 10 such pairs across 8 people on 2026-09-19. Joining that table directly from
-- a day-driven query multiplies the DAY ROWS — which is how one worker's days
-- were once doubled into a real overpayment. get_outstanding_payouts has always
-- collapsed it to one row per (staff_id, facility_id) BEFORE joining. The fix
-- must not reintroduce the join it avoided.
--
-- ── WHAT THIS CHANGES ───────────────────────────────────────────────────────
-- 1. ONE DEFINITION. public.payout_rate_at_home() now owns the whole
--    resolution — the aggregation AND the fallback — and returns EXACTLY ONE
--    ROW per (worker, home). Both functions read it, so they cannot disagree
--    about what a worker is paid. This is the shape #771 established for the
--    unsettled-day guard (public.payout_unsettled_days): the duplicated CTE
--    becomes a function, and the copies become calls.
--
--    Note on shape: this deliberately does NOT hand the callers a second copy
--    of the COALESCE. The aggregated CTE and the fallback were TWO halves of
--    one rule kept in two places; the helper resolves both and hands back a
--    single number, so there is nothing left for a caller to get wrong. The
--    one-row-per-pair guarantee is structural — role_rate is grouped, so the
--    LEFT JOIN onto it cannot fan out — and is asserted directly in
--    supabase/tests/payout_rate/03_behaviour.sql.
--
-- 2. THE PREVIEW PRICES PER HOME. Because the rate now varies by home, it can
--    no longer be a GROUP BY key on `agg` — a worker with two homes under one
--    paying company would have split into TWO preview rows, which is the same
--    fan-out in a different disguise. `agg` carries four aggregates instead
--    (rate_variants / one_rate / rateless_rows / paid_rate_sum) and `ranked`
--    turns them into the rate and the gross, mirroring what
--    get_outstanding_payouts already reports:
--
--      one rate in the row   → that rate, and d * rate — the old expression,
--                              byte for byte, which is why every worker whose
--                              rate comes off the staff record is unmoved
--      several rates         → the blended average over the paid days, and the
--                              sum of those days' rates
--      any day-row with no
--      rate at all           → rate_missing, and a NULL gross
--
--    That last line is the one deliberate behaviour choice: a rate nobody
--    entered must read as "missing", never as money. It is what the preview
--    does today (d * NULL = NULL) and it is kept.
--
-- ── WHAT THIS DOES NOT CHANGE ───────────────────────────────────────────────
-- No tables. No output column's name, type or position — in either function.
-- The day set, day_source, approved_days, open_days and its shared definition
-- (public.payout_unsettled_days), the approved-timecard flag, loans and their
-- caps, adjustments, the supplemental branch, the report-only branch, LLC
-- attribution and the ORDER BY are all carried through untouched and asserted.
--
-- get_outstanding_payouts' OUTPUT IS UNCHANGED, provably: its rate_at_home CTE
-- was `max(pay_rate) GROUP BY (staff, facility)` over active rows and its
-- eff_rate was `COALESCE(r.pay_rate, st.pay_rate)`. The helper computes exactly
-- that, and it emits a row for every (staff, facility) pair — so the LEFT JOIN,
-- whose left side already INNER JOINs both staff and facility, always finds one
-- and the outer COALESCE has nothing left to do. supabase/tests/payout_rate
-- proves it row for row.
--
-- NOT TOUCHED, BY INSTRUCTION: generate_disbursement_batch (the live payout-run
-- engine, protected), record_contractor_payment, payout_run_mark_paid. What the
-- other rate-resolving functions do, and which of them are wrong, is reported
-- in the PR body — this migration only reports it, it does not edit them.
--
-- ── ⚠️ WHY THIS IS ASSERTED TEXT SURGERY ────────────────────────────────────
-- Both functions have been rewritten repeatedly (the preview four times in
-- eight days), and a hand-copied CREATE OR REPLACE written today silently
-- reverts whatever lands between now and merge. So this migration does what
-- 20260904130000, 20260905140200 and 20260910221710 established: it reads each
-- function's OWN pg_get_functiondef, asserts every old expression occurs
-- exactly once, replaces only those bytes, checks the length moved by exactly
-- the substitution arithmetic, asserts that everything else survived, and
-- refuses — rolling the whole migration back — on any mismatch. A wrong count
-- means the live function is not what this was written against, which is
-- precisely when a rewrite must stop.
--
-- Neither return type changes, so both are CREATE OR REPLACEd in place: no
-- DROP, ACLs and COMMENTs preserved (both comments are restated anyway).
--
-- ── WHAT THIS IS WORTH IN LIVE DOLLARS TODAY: NOTHING. READ THIS. ───────────
-- Measured read-only against production on 2026-09-19. All 49 active
-- (worker, home) role-assignment rows carrying a rate carry a rate EQUAL to the
-- worker's staff.pay_rate — redundant copies — so the two functions agree on
-- every live row right now, and this change moves no number:
--
--   current period 09/05-09/18, 59 (worker, company) rows
--     gross before  $95,020.00      rate_missing before  2
--     gross after   $95,020.00      rate_missing after   2   (no rate anywhere)
--     newly priced  0    repriced  0    rows with two rates  0
--
-- Shanice's staff record has since been given $160 as well, which is why the
-- symptom no longer reproduces. That is exactly the point: the defect is LATENT,
-- not fixed. It bites the next time a rate is entered where the office enters
-- one — on the role assignment — and nowhere else, and it did bite for a week.
-- A reviewer should expect this migration to change no dollar on merge.
--
-- Read from production (ntkmjjfjlipdqxkykrtw) on 2026-09-19:
--   public.get_outstanding_payouts(text,uuid)    md5 7db1a6fe58bb3dcb2a03f9072bce7c61,  6659 chars
--   public.get_period_payout_preview(date,date)  md5 7568bbd936f24cf2a2de0d6ab687cfc8, 14047 chars
-- and after the substitutions, 6,988 and 16,197 chars. Both texts are in
-- supabase/tests/payout_rate/00a_*.sql and 00b_*.sql, which the proof harness
-- re-checksums before it will run.
--
-- Proof: scripts/verify-payout-rate-sql.sh loads the two functions verbatim
-- from production (checksummed), shows the reported regression on that text,
-- applies this migration, and re-runs it.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. payout_rate_at_home — the one definition of "what this worker is paid
--    for a day at this home"
-- ---------------------------------------------------------------------------
-- EXACTLY ONE ROW per (staff_id, facility_id), for every worker and every home
-- — including pairs with no role assignment, which is what lets the callers
-- drop their own COALESCE entirely instead of keeping a second copy of it.
--
-- The rule, in order:
--   1. the highest pay_rate on the worker's ACTIVE role assignments at that
--      home — max(), which is also the tie-break get_outstanding_payouts has
--      always applied to the duplicate active rows
--   2. else the rate on the staff record
--   3. else NULL — nobody has entered one, and both callers must SAY so
--
-- rate_source is for humans and for tests; no caller reads it.
--
-- The GROUP BY in role_rate is the FAN-OUT GUARD: it makes the LEFT JOIN below
-- one-to-one by construction, so no caller can multiply its day count on the
-- duplicate active rows. Nothing that reads a rate should ever touch
-- staff_role_assignment directly again.
--
-- SECURITY INVOKER, no search_path override, tables schema-qualified: called
-- from the SECURITY DEFINER get_outstanding_payouts it runs as the definer,
-- called from the invoker-rights preview it runs as the caller — exactly as the
-- inline expressions it replaces did. Same contract as payout_unsettled_days.
CREATE OR REPLACE FUNCTION public.payout_rate_at_home()
RETURNS TABLE (
  staff_id    uuid,
  facility_id uuid,
  pay_rate    numeric,
  rate_source text
)
LANGUAGE sql STABLE
AS $function$
WITH role_rate AS (
  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate,
       CASE WHEN rr.pay_rate IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate IS NOT NULL THEN 'staff'
            END AS rate_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id;
$function$;

COMMENT ON FUNCTION public.payout_rate_at_home() IS
  'The one definition of a worker''s pay rate at a home, read by '
  'get_outstanding_payouts and get_period_payout_preview so the two can never '
  'disagree about what someone is paid. Exactly one row per (staff_id, '
  'facility_id) for every worker and every home: the highest pay_rate on their '
  'ACTIVE staff_role_assignment rows at that home, else staff.pay_rate, else '
  'NULL. The aggregation is the fan-out guard — staff_role_assignment carries '
  'duplicate active rows per (worker, home) and joining it directly from a '
  'day-driven query multiplies the day count. Nothing that reads a rate should '
  'touch that table directly.';

-- Callable by everyone the two readers are callable by, or the preview would
-- fail for a caller the preview itself admits.
REVOKE EXECUTE ON FUNCTION public.payout_rate_at_home() FROM public;
GRANT EXECUTE ON FUNCTION public.payout_rate_at_home() TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. get_outstanding_payouts — reads the shared definition
-- ---------------------------------------------------------------------------
-- Output-identical. Two substitutions: the inline aggregated CTE becomes a call
-- to the helper, and eff_rate drops the COALESCE the helper now performs.
DO $mig$
DECLARE
  v_def   text;
  v_next  text;
  v_len   int;
  v_n_old int;
  v_n_new int;
  r       record;
BEGIN
  SELECT pg_get_functiondef('public.get_outstanding_payouts(text,uuid)'::regprocedure) INTO v_def;
  RAISE NOTICE 'get_outstanding_payouts: live definition md5 %, % chars', md5(v_def), length(v_def);

  -- Refuse a definition that predates the shared unsettled-day guard (#771).
  -- The needles below do not touch it, but a database without 20260910130000 is
  -- not the database this was written against.
  IF position('public.payout_unsettled_days(p.period_start, p.period_end)' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_outstanding_payouts does not read public.payout_unsettled_days — 20260910130000 has not been applied. Refusing to patch.';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      -- ── the aggregated CTE becomes a call to the one definition
      ('the aggregated rate CTE becomes a call to payout_rate_at_home',
       E'rate_at_home AS (\n' ||
        E'  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate\n' ||
        E'    FROM staff_role_assignment sra\n' ||
        E'   WHERE sra.status = ''active''\n' ||
        E'   GROUP BY sra.staff_id, sra.facility_id\n' ||
        E'),\n',
       E'-- THE PAY RATE. One definition, shared with get_period_payout_preview:\n' ||
        E'-- public.payout_rate_at_home. EXACTLY ONE ROW per (worker, home), for every\n' ||
        E'-- worker and every home -- the aggregation that used to sit here is inside the\n' ||
        E'-- function now, so nothing here can fan out the day count on the duplicate\n' ||
        E'-- active role-assignment rows live data carries, and the fallback to\n' ||
        E'-- staff.pay_rate is resolved there too rather than restated below.\n' ||
        E'rate_at_home AS (\n' ||
        E'  SELECT r.staff_id, r.facility_id, r.pay_rate\n' ||
        E'    FROM public.payout_rate_at_home() r\n' ||
        E'),\n',
       1),

      -- ── the COALESCE moves into the helper; the join always finds its row
      ('eff_rate reads the resolved rate straight off the helper',
       E'         COALESCE(r.pay_rate, st.pay_rate) AS eff_rate\n',
       E'         r.pay_rate AS eff_rate\n',
       1)
    ) AS t(label, needle, replacement, expected)
  LOOP
    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.get_outstanding_payouts [%]: expected % occurrence(s) of the old expression, found %. The live function is not what this migration was written against — look before rewriting it.',
        r.label, r.expected, v_n_old;
    END IF;

    v_len  := length(v_def);
    v_next := replace(v_def, r.needle, r.replacement);

    IF (length(v_next) - length(replace(v_next, r.needle, ''))) / length(r.needle) <> 0 THEN
      RAISE EXCEPTION 'Patch [%] left the old expression behind', r.label;
    END IF;
    v_n_new := (length(v_next) - length(replace(v_next, r.replacement, ''))) / length(r.replacement);
    IF v_n_new <> r.expected THEN
      RAISE EXCEPTION 'Patch [%] did not produce % replacement(s), produced %', r.label, r.expected, v_n_new;
    END IF;
    IF length(v_next) <> v_len + r.expected * (length(r.replacement) - length(r.needle)) THEN
      RAISE EXCEPTION 'Patch [%] changed the definition length unexpectedly', r.label;
    END IF;

    v_def := v_next;
    RAISE NOTICE 'patched get_outstanding_payouts: %', r.label;
  END LOOP;

  -- ── EVERYTHING THAT MUST HAVE SURVIVED ──────────────────────────────────
  IF position('FROM public.payout_rate_at_home() r' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition does not call public.payout_rate_at_home()';
  END IF;
  IF position('staff_role_assignment' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched definition still reads staff_role_assignment directly — the rate must come from the helper only';
  END IF;
  IF position('LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost the rate_at_home join';
  END IF;
  IF position('SUM(tc.pay_days * tc.eff_rate)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the gross expression';
  END IF;
  IF position('count(DISTINCT tc.eff_rate)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: rate_variants';
  END IF;
  IF position('public.payout_unsettled_days(p.period_start, p.period_end)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the shared unsettled-day call';
  END IF;
  IF position('ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the ORDER BY';
  END IF;
  IF position('unsettled_dates date[])' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the return type';
  END IF;

  EXECUTE v_def;
  RAISE NOTICE 'get_outstanding_payouts: replaced, md5 % (% chars)',
    md5(pg_get_functiondef('public.get_outstanding_payouts(text,uuid)'::regprocedure)),
    length(pg_get_functiondef('public.get_outstanding_payouts(text,uuid)'::regprocedure));
END
$mig$;

-- ---------------------------------------------------------------------------
-- 3. get_period_payout_preview — reads the shared definition
-- ---------------------------------------------------------------------------
-- Five substitutions. The rate becomes per-day-row (and therefore per home),
-- stops being a GROUP BY key, and `ranked` derives the rate and the gross from
-- it. Nothing else moves.
DO $mig$
DECLARE
  v_def   text;
  v_next  text;
  v_len   int;
  v_n_old int;
  v_n_new int;
  r       record;
BEGIN
  SELECT pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure) INTO v_def;
  RAISE NOTICE 'get_period_payout_preview: live definition md5 %, % chars', md5(v_def), length(v_def);

  -- ── REFUSE TO PATCH A DEFINITION THAT PREDATES THE LOAN CAPS ─────────────
  IF v_def NOT LIKE '%least(l.installment_amount, l.balance_remaining)%'
     OR v_def NOT LIKE '%and l.balance_remaining > 0%'
     OR v_def NOT LIKE '%l.first_period_start is null or l.first_period_start <= s%' THEN
    RAISE EXCEPTION 'get_period_payout_preview does not carry the loan deduction caps (20260905140200). Refusing to patch — apply that migration first.';
  END IF;

  -- ── OR THE SHARED OPEN-DAYS DEFINITION (#771) ────────────────────────────
  IF position('public.payout_unsettled_days(s, e)' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_period_payout_preview still carries the inline open_src CTE — 20260910130000 has not been applied. Refusing to patch.';
  END IF;

  -- ── OR THE APPROVED-DAYS FLAG (20260910221710) ───────────────────────────
  -- `b.paid` is read by the aggregates this migration adds. A definition
  -- without it is not the one these needles were written against.
  IF position('case when v_require then 0 else 1 end from sched' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_period_payout_preview does not carry the approved-timecard weight (20260910221710). Refusing to patch — apply that migration first.';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      -- ── the rate comes from the shared definition, per DAY ROW
      ('the rate comes from payout_rate_at_home, per day row and so per home',
       E'           st.pay_rate as r, st.payment_method as pm\n' ||
        E'    from alldays a\n' ||
        E'    join staff st on st.id = a.sid\n' ||
        E'    join facility f on f.id = a.fid\n' ||
        E'  ),\n',
       E'           er.pay_rate as r, st.payment_method as pm\n' ||
        E'    from alldays a\n' ||
        E'    join staff st on st.id = a.sid\n' ||
        E'    join facility f on f.id = a.fid\n' ||
        E'    -- THE PAY RATE, per day row and therefore per HOME: the same definition\n' ||
        E'    -- get_outstanding_payouts reads, public.payout_rate_at_home. It returns\n' ||
        E'    -- EXACTLY ONE ROW per (worker, home) -- the aggregation over the duplicate\n' ||
        E'    -- active role-assignment rows, and the fallback to staff.pay_rate,\n' ||
        E'    -- both happen in there -- so this join cannot fan out the day count.\n' ||
        E'    left join public.payout_rate_at_home() er\n' ||
        E'           on er.staff_id = a.sid and er.facility_id = a.fid\n' ||
        E'  ),\n',
       1),

      -- ── the rate can no longer be a GROUP BY key: four aggregates instead
      ('the rate stops being a grouping key and becomes four aggregates',
       E'    select b.sid, b.w, b.ak, b.pl, b.pm, b.r,\n' ||
        E'           string_agg(distinct b.loc, '', '') loc,\n',
       E'    select b.sid, b.w, b.ak, b.pl, b.pm,\n' ||
        E'           -- b.r is one number per (worker, HOME) now, not per worker, so it\n' ||
        E'           -- cannot be a GROUP BY key: a worker with two homes under one paying\n' ||
        E'           -- company would split into TWO rows -- the same fan-out in a\n' ||
        E'           -- different disguise. These four carry the rate instead, and\n' ||
        E'           -- `ranked` below turns them into the rate and the gross.\n' ||
        E'           count(distinct b.r)                 as rate_variants,\n' ||
        E'           min(b.r)                            as one_rate,\n' ||
        E'           count(*) filter (where b.r is null) as rateless_rows,\n' ||
        E'           sum(b.r) filter (where b.paid = 1)  as paid_rate_sum,\n' ||
        E'           string_agg(distinct b.loc, '', '') loc,\n',
       1),

      -- ── drop it from the GROUP BY. It never split a group: it was
      --    st.pay_rate, functionally dependent on b.sid.
      ('drop the rate from the GROUP BY',
       E'    from base b group by b.sid, b.w, b.ak, b.pl, b.pm, b.r\n',
       E'    from base b group by b.sid, b.w, b.ak, b.pl, b.pm\n',
       1),

      -- ── ranked derives the rate and the gross
      ('ranked derives the rate and the gross from the four aggregates',
       E'  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),\n',
       E'  ranked as (\n' ||
        E'    select a.*,\n' ||
        E'           -- THE RATE. One rate in the row -> that rate, unrounded, which is\n' ||
        E'           -- what a single staff-level number always produced. Several rates ->\n' ||
        E'           -- the blended average over the paid days, exactly what\n' ||
        E'           -- get_outstanding_payouts reports for the same worker.\n' ||
        E'           case when a.rate_variants <= 1 then a.one_rate\n' ||
        E'                when a.d > 0 then round(a.paid_rate_sum / a.d, 2)\n' ||
        E'                else a.one_rate end as eff_rate,\n' ||
        E'           -- THE GROSS. Any day row with no rate at all makes it NULL, as it\n' ||
        E'           -- always has (d * NULL): a rate nobody entered must read as\n' ||
        E'           -- "missing", never as money. Otherwise d * rate when the rate is\n' ||
        E'           -- uniform -- the old expression, byte for byte -- else the sum\n' ||
        E'           -- of the rates on the paid days.\n' ||
        E'           case when a.rateless_rows > 0 then null::numeric\n' ||
        E'                when a.rate_variants <= 1 then (a.d * a.one_rate)::numeric\n' ||
        E'                else a.paid_rate_sum::numeric end as eff_gross,\n' ||
        E'           row_number() over (partition by a.sid order by a.d desc, a.pl) rn\n' ||
        E'      from agg a),\n',
       1),

      -- ── the worker branch reads them, and rate_missing means "no rate on
      --    some day of this row", not "no rate on the staff record"
      ('the worker branch reads the derived rate, gross and rate_missing',
       E'  select r.sid, r.w, nullif(r.ak,''''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,\n' ||
        E'         coalesce(ln.amt, 0),\n' ||
        E'         coalesce(adj.amt, 0),\n' ||
        E'         (r.d*r.r) - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),\n' ||
        E'         r.pm, (r.r is null), r.src,\n',
       E'  select r.sid, r.w, nullif(r.ak,''''), r.pl, r.loc, r.d, r.eff_rate, r.eff_gross,\n' ||
        E'         coalesce(ln.amt, 0),\n' ||
        E'         coalesce(adj.amt, 0),\n' ||
        E'         r.eff_gross - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),\n' ||
        E'         r.pm, (r.rateless_rows > 0), r.src,\n',
       1)
    ) AS t(label, needle, replacement, expected)
  LOOP
    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.get_period_payout_preview [%]: expected % occurrence(s) of the old expression, found %. The live function is not what this migration was written against — look before rewriting it.',
        r.label, r.expected, v_n_old;
    END IF;

    v_len  := length(v_def);
    v_next := replace(v_def, r.needle, r.replacement);

    IF (length(v_next) - length(replace(v_next, r.needle, ''))) / length(r.needle) <> 0 THEN
      RAISE EXCEPTION 'Patch [%] left the old expression behind', r.label;
    END IF;
    v_n_new := (length(v_next) - length(replace(v_next, r.replacement, ''))) / length(r.replacement);
    IF v_n_new <> r.expected THEN
      RAISE EXCEPTION 'Patch [%] did not produce % replacement(s), produced %', r.label, r.expected, v_n_new;
    END IF;
    IF length(v_next) <> v_len + r.expected * (length(r.replacement) - length(r.needle)) THEN
      RAISE EXCEPTION 'Patch [%] changed the definition length unexpectedly', r.label;
    END IF;

    v_def := v_next;
    RAISE NOTICE 'patched get_period_payout_preview: %', r.label;
  END LOOP;

  -- ── EVERYTHING THAT MUST HAVE SURVIVED THE SURGERY ───────────────────────
  -- Asserted on the derived text BEFORE it is executed, so a needle that ate
  -- something it should not have cannot reach the database.
  IF position('left join public.payout_rate_at_home() er' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition does not read public.payout_rate_at_home()';
  END IF;
  IF position('staff_role_assignment' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched definition reads staff_role_assignment directly — the rate must come from the helper only';
  END IF;
  IF position('st.pay_rate' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched definition still reads st.pay_rate — the staff-record-only resolution is the bug';
  END IF;
  -- loans, in full
  IF position('least(l.installment_amount, l.balance_remaining) amt' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: least(l.installment_amount, l.balance_remaining) amt';
  END IF;
  IF position('and l.balance_remaining > 0' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: and l.balance_remaining > 0';
  END IF;
  IF position('and (l.first_period_start is null or l.first_period_start <= s)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: and (l.first_period_start is null or l.first_period_start <= s)';
  END IF;
  -- the day set, the flag and the three day counts
  IF position('case when v_require then 0 else 1 end from sched' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the approved-timecard weight';
  END IF;
  IF position('count(*) filter (where b.paid = 1) d,' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the weighted day count';
  END IF;
  IF position('count(*) filter (where b.src = ''timecard'') ad,' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: approved_days';
  END IF;
  IF position('else ''mixed'' end as src' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: day_source';
  END IF;
  IF position('unconf_src as (' in v_def) = 0 OR position('unappr_src as (' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the unconfirmed / unapproved counts';
  END IF;
  IF position('orphan as (' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the report-only branch';
  END IF;
  -- open days, from the shared definition
  IF position('from public.payout_unsettled_days(s, e) u' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: from public.payout_unsettled_days(s, e) u';
  END IF;
  IF position('where u.open_timecard or u.service_date < v_today' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the open-day window';
  END IF;
  -- LLC attribution, the supplemental branch and the ordering
  IF position('not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the supplemental predicate';
  END IF;
  IF position('supp_src as (' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: supp_src as (';
  END IF;
  IF position('Unapplied from the ' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the supplemental note';
  END IF;
  IF position('order by 2, 4, 18;' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: order by 2, 4, 18;';
  END IF;
  IF position('require_approved boolean)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: the return type';
  END IF;
  -- The loan expressions must appear exactly once each, as they did before.
  IF (length(v_def) - length(replace(v_def, 'least(l.installment_amount, l.balance_remaining) amt', '')))
     / length('least(l.installment_amount, l.balance_remaining) amt') <> 1 THEN
    RAISE EXCEPTION 'the loan cap appears more or less than once in the patched definition';
  END IF;

  EXECUTE v_def;
  RAISE NOTICE 'get_period_payout_preview: replaced, md5 % (% chars)',
    md5(pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure)),
    length(pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure));
END
$mig$;

-- ---------------------------------------------------------------------------
-- 4. Comments and grants, restated so the intent is on the page
-- ---------------------------------------------------------------------------
-- CREATE OR REPLACE preserved both ACLs and both COMMENTs; these are a restatement,
-- not a repair.
COMMENT ON FUNCTION public.get_outstanding_payouts(text, uuid) IS
  'Everything still owed to contractors, ALL-TIME rather than for one period: '
  'every (worker, paying LLC, pay period) back to 2026-06-27 with approved '
  'unpaid timecards or unapplied adjustments. days_unsettled is the do-not-pay-'
  'yet signal, read from payout_unsettled_days: scheduled days at that company '
  'in that period with no approved/paid timecard behind them, plus any timecard '
  'there that is neither approved nor paid. The pay rate is read from '
  'payout_rate_at_home — the one definition, shared with '
  'get_period_payout_preview: the highest rate on the worker''s active role '
  'assignments at that home, else staff.pay_rate. It returns one row per '
  '(staff, facility), which is what stops the duplicate active role rows from '
  'fanning out the day count. worked_at and unsettled_dates are appended after '
  'the columns the screen reads by name.';

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'The pay rate is read from payout_rate_at_home — the same definition '
  'get_outstanding_payouts uses, so the preview and the Payments screen cannot '
  'disagree about what a worker is paid: the highest rate on their active role '
  'assignments at that home, else staff.pay_rate. Because the rate is per HOME, '
  'a row spanning two homes carries the blended average in rate and the sum of '
  'its days'' rates in gross; any day with no rate at all sets rate_missing and '
  'leaves gross NULL rather than pricing the day at zero. '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned. Day '
  'counting is unchanged: day_source still says whether a day came from an '
  'approved timecard or was projected from the schedule board. open_days / '
  'open_dates are what the Confirmed badge reads, from payout_unsettled_days — '
  'the same definition get_outstanding_payouts uses for days_unsettled. '
  'SUPPLEMENTAL rows: an unapplied adjustment this day-driven join cannot carry '
  'gets its own line at its OWN company with 0 days; a payout run cannot pay '
  'those lines, Record payment does, and the applied flag stops both paths '
  'paying it twice. adjustment_lines carries the individual adjustments behind '
  'every row''s total.';

REVOKE EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_outstanding_payouts(text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
