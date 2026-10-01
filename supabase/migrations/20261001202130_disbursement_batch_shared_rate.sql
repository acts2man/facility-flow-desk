-- ============================================================================
-- The payout-run ENGINE reads the shared rate definition, and stops paying
-- people twice.
--
-- ⚠️ THIS EDITS A PROTECTED FUNCTION. READ THIS PARAGRAPH FIRST. ─────────────
-- public.generate_disbursement_batch is on the protected list: it is the live
-- payout-run engine. When p_dry_run is false it INSERTs disbursement_batch and
-- disbursement_entry rows, flips timecards to 'paid' when p_mark_paid, and marks
-- staff_payroll_adjustment rows applied. Nothing in this repository is closer to
-- money leaving the building.
--
-- It is being edited deliberately, at the owner's explicit instruction, because
-- #846 established that a pay rate has exactly one definition and this function
-- is the last payout path still resolving its own — and resolving it wrongly in
-- four separate ways, one of which pays a worker TWICE. Leaving it alone would
-- have meant the run and the two screens that authorise it can disagree about
-- what a person is owed, which is the whole class of defect #846 closed.
--
-- What is NOT touched: the dry-run guards, pass 3 (adjustment-only lines), the
-- adjustment attachment loop, the paid-marking, the batch totals, the return
-- shape, and every column of disbursement_entry. Only the two driving queries
-- that resolve a rate are rewritten.
--
-- ── THE FOUR DEFECTS ────────────────────────────────────────────────────────
--
-- 1. THE DAILY BRANCH HAS NO STATUS FILTER.
--
--      left join staff_role_assignment sra
--             on sra.staff_id=s.id and sra.facility_id=rec.facility_id
--
--    No `and sra.status = 'active'`. A TERMINATED role assignment's rate can
--    price a payout run. Both payout screens filter on active. Live today: 51
--    (worker, home) pairs have an inactive role row and no active one, and 3 of
--    them have worked days on record — so the engine is reading a terminated
--    row's rate for them right now.
--
-- 2. IT PICKS A DUPLICATE ROW NON-DETERMINISTICALLY.
--    That is a `SELECT … INTO` with no aggregation and no ORDER BY. With two
--    active rows for one (worker, home) — 10 such pairs live, across 8 people —
--    the winner is whichever the plan happens to return first, not max(), which
--    is what get_outstanding_payouts and get_period_payout_preview use. The run
--    can disagree with both screens about the same worker. Note the day count
--    does NOT fan out here (days come from the pre-aggregated `rec`), so this is
--    a wrong-rate defect, not a doubled-days one.
--
-- 3. pay_rate_type IS RESOLVED OFF THAT SAME UNFILTERED ROW, AND IT GATES THE
--    WHOLE WORKER.
--
--      coalesce(sra.pay_rate_type, s.pay_rate_type) → v_type
--      if coalesce(v_type,'daily') <> 'daily' then continue; end if;
--
--    A stale 'monthly' on an INACTIVE role row silently drops the worker out of
--    the run: no line, no warning, no money. The person is simply not paid.
--
-- 4. THE MONTHLY BRANCH JOINS THE TABLE DIRECTLY.
--
--      join staff_role_assignment sra
--        on sra.staff_id=s.id and sra.is_primary and sra.status='active'
--
--    One loop iteration PER matching row, and each iteration inserts a
--    disbursement_entry. Two active is_primary rows for one worker pays them
--    TWICE. This is the doubled-payment shape, in the engine. No such duplicate
--    exists live today, which is the only reason it has not fired.
--
-- ── THE FIX ─────────────────────────────────────────────────────────────────
-- The rate comes from public.payout_rate_at_home() — the definition #846 gave
-- both payout screens — so all three payout paths now read ONE rate definition.
-- pay_rate_type gets its own definition of the same shape, and the monthly
-- branch aggregates before it joins.
--
-- 1. NEW public.payout_rate_type_at_home(). Same contract as
--    payout_rate_at_home: exactly one row per (worker, home), active rows only,
--    aggregated BEFORE anything joins to it, falling back to staff.pay_rate_type.
--    It is deliberately COUPLED to the rate: the role-assignment value it
--    returns is taken from the active row with the HIGHEST pay_rate — the very
--    row whose pay_rate max() picks — so a worker's rate and its basis always
--    come from one role assignment rather than from two different ones.
--
-- 2. Pass 1's resolution is HOISTED OUT OF THE LOOP into the driving query. It
--    used to be a per-iteration lookup; a set-returning helper called once per
--    iteration would be work squared. It is now two joins, evaluated once.
--
-- 3. Pass 2 aggregates the primary role rows to ONE ROW PER WORKER before
--    joining — the primary home is the highest-paid active primary row, ties
--    broken by facility_id — so it cannot emit two lines for one person.
--
-- 4. Both driving queries gain an explicit ORDER BY. Neither had one, so the
--    order entries were numbered in — and therefore which line an adjustment
--    attaches to when a worker has two lines of equal gross at one LLC — was
--    whatever the plan produced. That is now deterministic. It is the only
--    behaviour change here that is not one of the four defects, and it removes
--    nondeterminism rather than adding any.
--
-- ── ⚠️ WHAT THIS IS WORTH IN LIVE DOLLARS TODAY: NOTHING. ───────────────────
-- Measured read-only against production on 2026-09-19:
--
--   current period 09/05–09/18: 56 (worker, home) pairs, 486 days, $84,390.00
--     pairs reading an inactive role row ........ 0
--     pairs where the pick is non-deterministic .. 0
--     pairs that reprice under the new rule ...... 0
--     gross before = gross after = $84,390.00
--
--   every approved/paid day ever recorded: 143 pairs
--     pairs reading an inactive-only role row .... 3
--     pairs that would reprice ................... 0
--
--   Because every inactive role row's pay_rate EQUALS that worker's
--   staff.pay_rate (0 of 5 rate-carrying inactive-only pairs differ), and
--   because pay_rate_type is only ever 'daily' or NULL live, so nobody is
--   skipped by defect 3 today.
--
--   The monthly branch is currently DEAD: 0 active workers resolve to
--   pay_rate_type = 'monthly', so pass 2 emits nothing, and no worker has two
--   active is_primary rows. Defect 4 has never fired.
--
-- All four defects are LATENT. Every one of them fires the first time somebody
-- terminates a role assignment at a different rate, adds a second active row, or
-- puts a worker on monthly pay. A reviewer should expect this migration to move
-- no dollar on merge — and should not read that as the defects being harmless.
--
-- ── ⚠️ WHY THIS IS ASSERTED TEXT SURGERY ────────────────────────────────────
-- Same discipline as #846, and more necessary here: this is the payout engine.
-- The migration reads the function's OWN pg_get_functiondef, asserts each old
-- expression occurs exactly once, replaces only those bytes, checks the length
-- moved by exactly the substitution arithmetic, asserts that every dry-run
-- guard, pass 3, the adjustment loop, the paid-marking and the return shape
-- survived, and refuses — rolling the whole migration back — on any mismatch.
--
-- The return type (jsonb) does not change, so this is a CREATE OR REPLACE in
-- place: no DROP, the ACL is preserved.
--
-- Read from production (ntkmjjfjlipdqxkykrtw) on 2026-09-19:
--   public.generate_disbursement_batch(date,date,text,boolean,boolean)
--     md5 e4c4e5ede908840da361a8af8621ce0c, 11597 chars
-- The text is in supabase/tests/disbursement_rate/00_live_generate_disbursement_batch.sql,
-- which the proof harness re-checksums before it will run.
--
-- Proof: scripts/verify-disbursement-rate-sql.sh loads the engine verbatim from
-- production (checksummed), takes a DRY-RUN FINGERPRINT of a real payout run,
-- shows all four defects on that text, applies this migration, re-runs the same
-- dry run, and diffs the two fingerprints line by line. Every write in the
-- engine is behind `if not p_dry_run`, which is what makes that a pure read —
-- all six write sites were read and confirmed on 2026-09-19.
--
-- Depends on 20260919063500 (#846). This migration REFUSES to run without it.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Refuse without the shared rate definition
-- ---------------------------------------------------------------------------
DO $mig$
BEGIN
  IF NOT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = 'payout_rate_at_home') THEN
    RAISE EXCEPTION 'public.payout_rate_at_home() does not exist — 20260919063500 (#846, the shared rate definition) has not been applied. Refusing to patch the payout engine to read a function that is not there.';
  END IF;
END
$mig$;

-- ---------------------------------------------------------------------------
-- 1. payout_rate_type_at_home — the one definition of the PAY BASIS
-- ---------------------------------------------------------------------------
-- Sibling of payout_rate_at_home, same contract: EXACTLY ONE ROW per
-- (staff_id, facility_id), for every worker and every home, so a caller can
-- LEFT JOIN it without a second COALESCE and without any chance of fanning out.
--
-- The rule, in order:
--   1. the pay_rate_type on the worker's ACTIVE role assignment at that home
--      that carries the HIGHEST pay_rate — deliberately the SAME ROW whose rate
--      payout_rate_at_home's max() returns, so a worker's rate and the basis it
--      is paid on always come from one role assignment
--   2. else the pay_rate_type on the staff record
--   3. else NULL — the engine's own `coalesce(v_type,'daily')` then treats that
--      as daily, exactly as it does today
--
-- Ties on pay_rate are broken by sra.id so the answer is deterministic. In the
-- one edge case where every active row at that home has a NULL pay_rate, the
-- rate falls back to the staff record while the basis still comes from the
-- lowest-id role row; that is deterministic, and no live row has that shape.
--
-- SECURITY INVOKER, no search_path override, tables schema-qualified — the same
-- contract as payout_rate_at_home and payout_unsettled_days.
CREATE OR REPLACE FUNCTION public.payout_rate_type_at_home()
RETURNS TABLE (
  staff_id         uuid,
  facility_id      uuid,
  pay_rate_type    text,
  rate_type_source text
)
LANGUAGE sql STABLE
AS $function$
WITH role_type AS (
  SELECT sra.staff_id, sra.facility_id,
         (array_agg(sra.pay_rate_type
                    ORDER BY sra.pay_rate DESC NULLS LAST, sra.id))[1] AS pay_rate_type
    FROM public.staff_role_assignment sra
   WHERE sra.status = 'active'
     AND sra.staff_id IS NOT NULL
     AND sra.facility_id IS NOT NULL
   GROUP BY sra.staff_id, sra.facility_id
)
SELECT st.id AS staff_id,
       f.id  AS facility_id,
       COALESCE(rt.pay_rate_type, st.pay_rate_type) AS pay_rate_type,
       CASE WHEN rt.pay_rate_type IS NOT NULL THEN 'role_assignment'
            WHEN st.pay_rate_type IS NOT NULL THEN 'staff'
            END AS rate_type_source
  FROM public.staff st
  CROSS JOIN public.facility f
  LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id;
$function$;

COMMENT ON FUNCTION public.payout_rate_type_at_home() IS
  'The one definition of the pay BASIS (daily / monthly) for a worker at a home, '
  'sibling of payout_rate_at_home and read by generate_disbursement_batch. '
  'Exactly one row per (staff_id, facility_id) for every worker and every home: '
  'the pay_rate_type on the ACTIVE role assignment carrying the highest pay_rate '
  '— the same row payout_rate_at_home takes the rate from, so rate and basis '
  'never come from two different role assignments — else staff.pay_rate_type, '
  'else NULL. The aggregation is the fan-out guard: staff_role_assignment carries '
  'duplicate active rows per (worker, home). Resolving the basis off an '
  'unfiltered role row is how the payout engine silently skipped a worker out of '
  'a run entirely.';

REVOKE EXECUTE ON FUNCTION public.payout_rate_type_at_home() FROM public;
GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. generate_disbursement_batch — reads the shared definitions
-- ---------------------------------------------------------------------------
DO $mig$
DECLARE
  v_def   text;
  v_next  text;
  v_len   int;
  v_n_old int;
  v_n_new int;
  r       record;
BEGIN
  SELECT pg_get_functiondef('public.generate_disbursement_batch(date,date,text,boolean,boolean)'::regprocedure)
    INTO v_def;
  RAISE NOTICE 'generate_disbursement_batch: live definition md5 %, % chars', md5(v_def), length(v_def);

  -- Refuse a definition that predates pass 3 (the adjustment-only lines). The
  -- needles below do not touch it, but a database without it is not the database
  -- this was written against, and the surgery must not straddle two versions.
  IF position('PASS 3: ADJUSTMENT-ONLY LINES' in v_def) = 0 THEN
    RAISE EXCEPTION 'generate_disbursement_batch does not carry pass 3 (adjustment-only lines). Refusing to patch — the live engine is not what this migration was written against.';
  END IF;
  -- ...and one that predates the shared paying-LLC helper.
  IF position('public.payout_paying_llc(rec.staff_id, rec.facility_id)' in v_def) = 0 THEN
    RAISE EXCEPTION 'generate_disbursement_batch does not read public.payout_paying_llc. Refusing to patch.';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      -- ── PASS 1: the rate and its basis come from the shared definitions,
      --    resolved ONCE for the whole pass instead of once per iteration.
      ('pass 1 reads payout_rate_at_home and payout_rate_type_at_home',
       E'  for rec in\n' ||
        E'    select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days\n' ||
        E'    from timecard t\n' ||
        E'    where t.status=''approved'' and t.is_time_off=false and coalesce(t.pay_code,''regular'')=''regular''\n' ||
        E'      and t.work_date between p_period_start and p_period_end\n' ||
        E'    group by t.staff_id, t.facility_id\n' ||
        E'  loop\n' ||
        E'    select coalesce(sra.pay_rate, s.pay_rate), coalesce(sra.pay_rate_type, s.pay_rate_type),\n' ||
        E'           s.first_name||'' ''||s.last_name\n' ||
        E'      into v_rate, v_type, v_name\n' ||
        E'    from staff s\n' ||
        E'    left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id\n' ||
        E'    where s.id = rec.staff_id;\n',
       E'  for rec in\n' ||
        E'    -- THE RATE AND ITS BASIS, from the shared definitions:\n' ||
        E'    -- public.payout_rate_at_home (the one #846 gave both payout screens) and\n' ||
        E'    -- public.payout_rate_type_at_home. Each returns EXACTLY ONE ROW per\n' ||
        E'    -- (worker, home): active rows only, aggregated before anything joins to\n' ||
        E'    -- them, falling back to the staff record. So these joins cannot fan out\n' ||
        E'    -- the day count, cannot read a TERMINATED role row, and cannot disagree\n' ||
        E'    -- with the screens that authorise this run.\n' ||
        E'    --\n' ||
        E'    -- Hoisted out of the loop on purpose. This used to be a per-iteration\n' ||
        E'    -- lookup; a set-returning helper called once per iteration would be work\n' ||
        E'    -- squared, so the days are aggregated first and the rate joined once.\n' ||
        E'    with worked as (\n' ||
        E'      select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days\n' ||
        E'      from timecard t\n' ||
        E'      where t.status=''approved'' and t.is_time_off=false and coalesce(t.pay_code,''regular'')=''regular''\n' ||
        E'        and t.work_date between p_period_start and p_period_end\n' ||
        E'      group by t.staff_id, t.facility_id\n' ||
        E'    )\n' ||
        E'    select w.staff_id, w.facility_id, w.days,\n' ||
        E'           r.pay_rate       as eff_rate,\n' ||
        E'           ty.pay_rate_type as eff_type,\n' ||
        E'           s.first_name||'' ''||s.last_name as eff_name\n' ||
        E'    from worked w\n' ||
        E'    left join staff s on s.id = w.staff_id\n' ||
        E'    left join public.payout_rate_at_home() r\n' ||
        E'           on r.staff_id = w.staff_id and r.facility_id = w.facility_id\n' ||
        E'    left join public.payout_rate_type_at_home() ty\n' ||
        E'           on ty.staff_id = w.staff_id and ty.facility_id = w.facility_id\n' ||
        E'    order by w.staff_id, w.facility_id\n' ||
        E'  loop\n' ||
        E'    v_rate := rec.eff_rate; v_type := rec.eff_type; v_name := rec.eff_name;\n',
       1),

      -- ── PASS 2: one row per WORKER, not one per primary role row.
      ('pass 2 aggregates the primary role rows before joining',
       E'  for rec in\n' ||
        E'    select s.id as staff_id, s.first_name||'' ''||s.last_name as name, s.pay_frequency,\n' ||
        E'           sra.facility_id, coalesce(sra.pay_rate, s.pay_rate) as rate\n' ||
        E'    from staff s\n' ||
        E'    join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status=''active''\n' ||
        E'    where s.status=''active'' and coalesce(sra.pay_rate_type, s.pay_rate_type) = ''monthly''\n' ||
        E'  loop\n',
       E'  for rec in\n' ||
        E'    -- ONE ROW PER WORKER, not one per primary role row. The direct join this\n' ||
        E'    -- replaces produced a loop iteration -- and therefore a disbursement_entry\n' ||
        E'    -- -- for EVERY matching row, so two active is_primary rows for one worker\n' ||
        E'    -- PAID THEM TWICE. Aggregated first, exactly like the rate: the primary\n' ||
        E'    -- home is the highest-paid active primary role row, ties broken by\n' ||
        E'    -- facility_id so the choice is deterministic.\n' ||
        E'    with primary_home as (\n' ||
        E'      select sra.staff_id,\n' ||
        E'             (array_agg(sra.facility_id\n' ||
        E'                        order by sra.pay_rate desc nulls last, sra.facility_id))[1] as facility_id\n' ||
        E'        from staff_role_assignment sra\n' ||
        E'       where sra.is_primary and sra.status=''active'' and sra.staff_id is not null\n' ||
        E'       group by sra.staff_id\n' ||
        E'    )\n' ||
        E'    select s.id as staff_id, s.first_name||'' ''||s.last_name as name, s.pay_frequency,\n' ||
        E'           ph.facility_id, r.pay_rate as rate\n' ||
        E'    from staff s\n' ||
        E'    join primary_home ph on ph.staff_id = s.id\n' ||
        E'    left join public.payout_rate_at_home() r\n' ||
        E'           on r.staff_id = s.id and r.facility_id = ph.facility_id\n' ||
        E'    left join public.payout_rate_type_at_home() ty\n' ||
        E'           on ty.staff_id = s.id and ty.facility_id = ph.facility_id\n' ||
        E'    where s.status=''active'' and ty.pay_rate_type = ''monthly''\n' ||
        E'    order by s.id\n' ||
        E'  loop\n',
       1)
    ) AS t(label, needle, replacement, expected)
  LOOP
    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.generate_disbursement_batch [%]: expected % occurrence(s) of the old expression, found %. The live payout engine is not what this migration was written against — look before rewriting it.',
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
    RAISE NOTICE 'patched generate_disbursement_batch: %', r.label;
  END LOOP;

  -- ── THE FOUR DEFECTS ARE GONE ────────────────────────────────────────────
  IF position('coalesce(sra.pay_rate, s.pay_rate)' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched engine still resolves a rate itself: coalesce(sra.pay_rate, s.pay_rate)';
  END IF;
  IF position('coalesce(sra.pay_rate_type, s.pay_rate_type)' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched engine still resolves a pay basis itself: coalesce(sra.pay_rate_type, s.pay_rate_type)';
  END IF;
  IF position('left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched engine still carries the unfiltered role-assignment join';
  END IF;
  IF position('join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary' in v_def) <> 0 THEN
    RAISE EXCEPTION 'the patched engine still joins the primary role rows directly — that is the double-entry defect';
  END IF;
  -- Both helpers are read by both passes.
  IF (length(v_def) - length(replace(v_def, 'public.payout_rate_at_home()', ''))) / length('public.payout_rate_at_home()') <> 2 THEN
    RAISE EXCEPTION 'the patched engine does not read public.payout_rate_at_home() exactly twice (pass 1 and pass 2)';
  END IF;
  IF (length(v_def) - length(replace(v_def, 'public.payout_rate_type_at_home()', ''))) / length('public.payout_rate_type_at_home()') <> 2 THEN
    RAISE EXCEPTION 'the patched engine does not read public.payout_rate_type_at_home() exactly twice (pass 1 and pass 2)';
  END IF;
  -- The one remaining unaggregated read of that table is pass 3's DISPLAY-HOME
  -- preference, which resolves no rate and picks no money. It must survive.
  IF position('(exists (select 1 from staff_role_assignment sra' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost pass 3 display-home preference';
  END IF;

  -- ── EVERY WRITE GUARD, AND EVERYTHING ELSE, MUST HAVE SURVIVED ───────────
  -- Six `if not p_dry_run then` guards: batch insert, daily entry insert (+ the
  -- paid-marking inside it), monthly entry insert, adjustment-only entry insert,
  -- the adjustment attachment updates, and the batch totals update. If the count
  -- moved, the surgery touched a write path and must not reach the database.
  IF (length(v_def) - length(replace(v_def, 'if not p_dry_run then', ''))) / length('if not p_dry_run then') <> 6 THEN
    RAISE EXCEPTION 'the patched engine does not carry exactly 6 dry-run guards — the surgery touched a write path';
  END IF;
  IF position('insert into disbursement_batch (period_start, period_end, llc_id, status)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the batch insert';
  END IF;
  IF (length(v_def) - length(replace(v_def, 'insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)', '')))
     / length('insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)') <> 3 THEN
    RAISE EXCEPTION 'the patched engine does not carry exactly 3 disbursement_entry inserts (daily, monthly, adjustment-only)';
  END IF;
  IF position('update timecard set status=''paid'', disbursement_batch_id=v_batch_id' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the paid-marking';
  END IF;
  IF position('if p_mark_paid then' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the p_mark_paid guard';
  END IF;
  IF position('set applied = true, applied_at = now(), applied_batch_id = v_batch_id' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: marking adjustments applied';
  END IF;
  IF position('PASS 3: ADJUSTMENT-ONLY LINES' in v_def) = 0
     OR position('having sum(a.amount) > 0' in v_def) = 0
     OR position('''adjustment_only''' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: pass 3';
  END IF;
  IF position('select distinct on (r.staff_id, r.llc)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the adjustment attachment loop';
  END IF;
  IF position('set total_gross = v_total, total_adjustments = round(v_adj_total, 2),' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the batch totals update';
  END IF;
  -- The gross expressions and the monthly factor are the money; they are not
  -- named by any needle and must be byte-identical.
  IF position('v_gross := round(coalesce(v_rate,0) * rec.days, 2);' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the daily gross expression';
  END IF;
  IF position('v_gross := round(coalesce(rec.rate,0) * v_factor, 2);' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the monthly gross expression';
  END IF;
  IF position('when ''semimonthly'' then 0.5 when ''biweekly'' then 12.0/26.0' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the pay-frequency factor';
  END IF;
  IF position('if coalesce(v_type,''daily'') <> ''daily'' then continue; end if;' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched engine lost: the daily-basis gate';
  END IF;
  -- The return shape every caller reads by name.
  FOR r IN SELECT unnest(ARRAY[
      '''ok'',true,''dry_run'',p_dry_run,''batch_id'',v_batch_id',
      '''entry_count'',v_count', '''total_gross'',round(v_total,2)',
      '''total_adjustments'',round(v_adj_total,2)', '''total_net'',round(v_total + v_adj_total,2)',
      '''adjustments_applied'',v_applied', '''negative_net_entries''',
      '''unpayable_deductions''', '''entries'',v_entries']) AS frag
  LOOP
    IF position(r.frag in v_def) = 0 THEN
      RAISE EXCEPTION 'the patched engine lost a return field: %', r.frag;
    END IF;
  END LOOP;

  EXECUTE v_def;
  RAISE NOTICE 'generate_disbursement_batch: replaced, md5 % (% chars)',
    md5(pg_get_functiondef('public.generate_disbursement_batch(date,date,text,boolean,boolean)'::regprocedure)),
    length(pg_get_functiondef('public.generate_disbursement_batch(date,date,text,boolean,boolean)'::regprocedure));
END
$mig$;

-- ---------------------------------------------------------------------------
-- 3. Comment and grants, restated so the intent is on the page
-- ---------------------------------------------------------------------------
COMMENT ON FUNCTION public.generate_disbursement_batch(date, date, text, boolean, boolean) IS
  'The payout-run engine: builds a disbursement batch for a pay period. Pass 1 '
  'pays approved daily timecards, pass 2 pays monthly workers, pass 3 gives an '
  'unapplied positive adjustment its own zero-work line, then adjustments attach '
  'to lines and the batch totals are written. Writes nothing when p_dry_run. '
  'THE PAY RATE AND THE PAY BASIS COME FROM payout_rate_at_home and '
  'payout_rate_type_at_home — the same definitions get_outstanding_payouts and '
  'get_period_payout_preview read, so the run and the screens that authorise it '
  'cannot disagree about what a worker is owed. Both helpers return exactly one '
  'row per (worker, home), which is what stops the duplicate active role rows '
  'from fanning out; pass 2 aggregates the primary role rows for the same reason, '
  'because one loop iteration is one payment. Never resolve a rate or a basis in '
  'here again.';

GRANT EXECUTE ON FUNCTION public.generate_disbursement_batch(date, date, text, boolean, boolean) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
