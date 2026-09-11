-- ============================================================================
-- A scheduled day with no signed time report pays zero — behind a flag.
--
-- SHIPS DARK. app_config.payout_require_approved_timecard, seeded 'off'. With
-- it off the preview returns byte-identical dollars to what it returns today.
--
-- ── THE TWO DEFECTS ─────────────────────────────────────────────────────────
-- get_period_payout_preview's day set is `tc UNION ALL sched`:
--
--   tc     approved, regular, non-time-off timecards
--   sched  schedule_assignment rows with NO timecard AT ALL behind them
--
-- 1. `sched` makes the schedule BOARD the pay record. Nobody confirmed the
--    person was there; the board said they would be, so they get paid.
--    Measured 2026-09-10 for the current 09/05–09/18 period: 100 scheduled
--    day-rows carry no timecard at all, worth $17,300. 24 of those have
--    ALREADY PASSED — 11 caregivers, 6 companies, $3,980 — and are the ones
--    that are unambiguously wrong today; the other 76 are future-dated shifts
--    that cannot have a report yet but are being counted as paid days anyway.
--
-- 2. A timecard that EXISTS but is not approved — pending, or rejected and
--    never resubmitted — is excluded from `tc` AND switches off the `sched`
--    fallback, because `sched` requires that NO timecard exists. The day is in
--    neither branch. It pays ZERO today, with no row, no badge and no warning.
--    Worse: a worker whose WHOLE period is unapproved reports has no row on the
--    preview at all. Mereoni Rakula on 2026-09-05 is exactly that — the live
--    function returns nothing for her.
--
-- ⚠️ WHY THIS IS TEXT SURGERY ON THE LIVE DEFINITION ─────────────────────────
-- get_period_payout_preview has been dropped and recreated three times in three
-- days — 20260902130200 (LLC-aware attribution), 20260905120100 (supplemental
-- lines), and then PATCHED by 20260905140200 (loan deduction caps). Each round
-- has risked deleting the last one's work, and an earlier draft of THIS change
-- would have done exactly that: it was a DROP-and-recreate written against the
-- definition as it stood on 2026-09-05, before the loan caps landed. Executing
-- it would have silently reverted all three of:
--
--     least(l.installment_amount, l.balance_remaining) amt
--     and l.balance_remaining > 0
--     and (l.first_period_start is null or l.first_period_start <= s)
--
-- So this migration does what 20260904130000 and 20260905140200 established: it
-- reads the function's OWN pg_get_functiondef, asserts each old expression
-- occurs exactly once, replaces only those bytes, checks the length moved by
-- exactly the substitution arithmetic, and refuses — rolling the whole
-- migration back — on any mismatch. A wrong count means the live function is
-- not what this was written against, which is precisely when a rewrite must
-- stop.
--
-- The one thing those migrations could do that this cannot is CREATE OR REPLACE
-- in place. This change ADDS SIX OUTPUT COLUMNS, and CREATE OR REPLACE cannot
-- change a function's return type, so a DROP is unavoidable. What makes that
-- safe here is that the text being created is the LIVE FUNCTION'S OWN
-- DEFINITION with eight asserted substitutions applied — not a copy typed from
-- somewhere else. Every byte not named by a needle is carried through
-- untouched, the loan CTE included, and the block asserts so explicitly both
-- before and after. The DROP also takes the ACL and the COMMENT with it: the
-- ACL is read out of pg_proc.proacl BEFORE the drop and replayed verbatim
-- afterwards (then asserted), and the COMMENT is re-stated below.
--
-- ⚠️ RE-DERIVED 2026-09-10. get_period_payout_preview moved again after this
-- was first written: 20260910130000_unsettled_day_guard_shared_definition.sql
-- replaced the inline open_src CTE with a call to the new shared
-- public.payout_unsettled_days(s, e), taking the definition from
-- md5 95f5041ea76ef020d7b9c961e19a3ca1 / 8362 chars to
-- md5 274d425c13ee375548fac4377c10131b / 8230 chars — 132 bytes shorter, and
-- that CTE is the ONLY thing that moved. All eight needles below still match
-- exactly once, because none of them touches open_src. What DID have to change
-- is one assertion: this file used to require `sa.status <> ''cancelled''` to
-- survive, and that predicate now lives inside payout_unsettled_days. It is
-- replaced by an assertion on the DELEGATION — requiring the old text would
-- refuse a definition that is correct, which is the failure mode these guards
-- exist to prevent in the other direction.
--
-- Verified against production (ntkmjjfjlipdqxkykrtw) on 2026-09-10, reading
-- pg_get_functiondef at md5 274d425c13ee375548fac4377c10131b, 8230 chars:
-- applying these eight substitutions offline yields 14,047 chars, removes nine
-- lines — every one of them a line this migration means to rewrite — and
-- touches no loan line, no supplemental line, not the ORDER BY and not the
-- open-days delegation. With the
-- flag OFF, the md5 over all twenty pre-existing columns of all thirty rows of
-- the 2026-08-22–2026-09-04 preview is d6400c2ef7b8637d5a8f16baf1ad6018 both
-- before and after: EVERY ROW IDENTICAL, net $40,496.15, loans $1,500.00.
--
-- ── THE FLAG IS A WEIGHT, NEVER A FILTER ────────────────────────────────────
--     alldays := tc rows      weight 1
--             ∪  sched rows   weight (0 when the rule is on, else 1)
--     days    := count(*) FILTER (WHERE weight = 1)
--
-- With the rule OFF every weight is 1, so that count IS count(*) and every
-- downstream number is the expression it was. With it ON the schedule rows are
-- still THERE, worth nothing — so which (worker, LLC) GROUPS exist is identical
-- in both modes. Turning the flag on therefore cannot make a worker disappear,
-- and cannot move a loan or an adjustment onto a different company by changing
-- what primary_row and supp_src's `not exists` can see. Filtering the rows out
-- would have done both.
--
-- ── OUT OF SCOPE, AND NOT REFERENCED ────────────────────────────────────────
-- Approval rules, the resubmit flow, timesheet links, the dispatch queue, the
-- issuer, billing. Loans are not changed either: every loan rule in this
-- function is carried through verbatim and asserted, and the payout run itself
-- (generate_disbursement_batch) never reads this function. open_days and its
-- shared definition (public.payout_unsettled_days) are read, never rewritten.
--
-- Numbered 20260910221710, restamped twice while this sat in review. #754 took
-- 20260907120000 (a shared timestamp collides on schema_migrations' primary
-- key — what scripts/lint-migrations.mjs now fails the build for), and
-- 20260907130000 was in turn older than the live ledger max (20260910170000),
-- which the incremental production deploy refuses. A pending migration's
-- version must be later than max(version) in the ledger at merge time; if this
-- sits long enough for the ledger to pass it again, it needs restamping again.
--
-- ── ONE OTHER FUNCTION IS PATCHED, AT THE FOOT OF THIS FILE ─────────────────
-- get_payout_runs.unconfirmed_days is wrong TODAY, independently of this flag:
-- it sums days by day_source, which is one label for a whole row, so every day
-- of a partly-unconfirmed worker is counted. Left alone, the run LIST would
-- say one number while the run DETAIL this PR adds says another. It is fixed
-- to read the per-row counts added above, by the same asserted surgery, so the
-- two screens agree by construction rather than by coincidence.
-- get_payout_runs is UNCHANGED in production since this was written
-- (md5 1a0a6ef58e6a29862bf566df1791b80a, 2891 chars), so that half applies
-- exactly as it was.
-- ============================================================================

-- The flag. Seeded OFF explicitly so the row is visible in app_config and can
-- be flipped without anybody having to know the key by heart.
INSERT INTO app_config (key, value)
VALUES ('payout_require_approved_timecard', 'off')
ON CONFLICT (key) DO NOTHING;

DO $patch$
DECLARE
  r        record;
  v_oid    oid;
  v_def    text;   -- the live definition, then progressively patched
  v_before text;   -- the live definition, untouched, for the final diff checks
  v_next   text;
  v_acl    text;
  v_n_old  int;
  v_n_new  int;
  v_len    int;
BEGIN
  SELECT p.oid INTO v_oid
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'get_period_payout_preview'
     AND pg_get_function_identity_arguments(p.oid) = 'p_start date, p_end date';

  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'public.get_period_payout_preview(date, date) does not exist — refusing to patch a function that is not there';
  END IF;

  v_def    := pg_get_functiondef(v_oid);
  v_before := v_def;

  -- RE-RUNNABLE: already carries the flag, so there is nothing to do.
  IF v_def LIKE '%v_require%' THEN
    RAISE NOTICE 'get_period_payout_preview already counts approved days only — left alone';
    RETURN;
  END IF;

  -- ── REFUSE TO PATCH A DEFINITION THAT PREDATES THE LOAN CAPS ──────────────
  -- If these are absent, 20260905140200 has not been applied to this database
  -- and the needles below were written against a function this is not. Stop
  -- rather than produce a definition that is right about days and wrong about
  -- money.
  IF v_def NOT LIKE '%least(l.installment_amount, l.balance_remaining)%'
     OR v_def NOT LIKE '%and l.balance_remaining > 0%'
     OR v_def NOT LIKE '%l.first_period_start is null or l.first_period_start <= s%' THEN
    RAISE EXCEPTION 'get_period_payout_preview does not carry the loan deduction caps (20260905140200). Refusing to patch — apply that migration first.';
  END IF;

  -- ── AND ONE THAT PREDATES THE SHARED OPEN-DAYS DEFINITION ────────────────
  -- 20260910130000 moved open_src onto public.payout_unsettled_days. The
  -- needles below do not touch open_src either way, but a definition still
  -- carrying the inline CTE is a database that has not had that migration,
  -- and patching it would leave the two payout functions disagreeing about
  -- which days are open. Stop instead.
  IF v_def NOT LIKE '%public.payout_unsettled_days(s, e)%' THEN
    RAISE EXCEPTION 'get_period_payout_preview still carries the inline open_src CTE — 20260910130000 (unsettled-day shared definition) has not been applied. Refusing to patch.';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      -- ── the return type gains six columns
      ('the return type gains six columns',
       E'supplemental boolean, supplemental_note text, adjustment_lines jsonb)\n' ||
        E' LANGUAGE plpgsql\n',
       E'supplemental boolean, supplemental_note text, adjustment_lines jsonb, approved_days bigint, unconfirmed_days integer, unconfirmed_lines jsonb, unapproved_days integer, unapproved_lines jsonb, require_approved boolean)\n' ||
        E' LANGUAGE plpgsql\n',
       1),

      -- ── read the flag once, fail-safe to OFF
      ('read the flag once, fail-safe to OFF',
       E'America/Los_Angeles'')::date;\n' ||
        E'begin\n',
       E'America/Los_Angeles'')::date;\n' ||
        E'  v_require boolean := coalesce(\n' ||
        E'    (select lower(btrim(c.value)) in (''on'',''true'',''enforce'',''1'',''yes'')\n' ||
        E'       from app_config c\n' ||
        E'      where c.key = ''payout_require_approved_timecard''),\n' ||
        E'    false);\n' ||
        E'begin\n',
       1),

      -- ── the flag is a WEIGHT on the day row, never a filter on the day set
      ('the flag is a WEIGHT on the day row, never a filter on the day set',
       E'    select sid, fid, wd, ''timecard''::text src from tc\n' ||
        E'    union all select sid, fid, wd, ''schedule''::text src from sched\n',
       E'    select sid, fid, wd, ''timecard''::text src, 1 as paid from tc\n' ||
        E'    union all select sid, fid, wd, ''schedule''::text src,\n' ||
        E'                     case when v_require then 0 else 1 end from sched\n',
       1),

      -- ── carry the weight through to the grouping
      ('carry the weight through to the grouping',
       E'f.name as loc, a.wd, a.src,\n' ||
        E'           st.pay_rate as r, st.payment_method as pm\n',
       E'f.name as loc, a.wd, a.src, a.paid,\n' ||
        E'           st.pay_rate as r, st.payment_method as pm\n',
       1),

      -- ── days become the weighted count; approved days are counted, not inferred
      ('days become the weighted count; approved days are counted, not inferred',
       E'           count(*) d,\n' ||
        E'           case when count(*) filter (where b.src=''timecard'') = count(*) then ''timecard''\n' ||
        E'                when count(*) filter (where b.src=''schedule'') = count(*) then ''schedule''\n' ||
        E'                else ''mixed'' end as src\n',
       E'           count(*) filter (where b.paid = 1) d,\n' ||
        E'           count(*) filter (where b.src = ''timecard'') ad,\n' ||
        E'           case when count(*) filter (where b.paid = 1) = 0 then ''schedule''\n' ||
        E'                when count(*) filter (where b.paid = 1 and b.src=''timecard'') = count(*) filter (where b.paid = 1) then ''timecard''\n' ||
        E'                when count(*) filter (where b.paid = 1 and b.src=''schedule'') = count(*) filter (where b.paid = 1) then ''schedule''\n' ||
        E'                else ''mixed'' end as src\n',
       1),

      -- ── the three counting CTEs, inserted ahead of the supplemental set
      ('the three counting CTEs, inserted ahead of the supplemental set',
       E'    group by x.osid, x.opl\n' ||
        E'  ),\n' ||
        E'  supp_src as (\n',
       E'    group by x.osid, x.opl\n' ||
        E'  ),\n' ||
        E'  -- ── UNCONFIRMED: scheduled, no time report AT ALL ────────────────────────\n' ||
        E'  -- The SAME predicate as `sched` above, plus the same staff/facility joins\n' ||
        E'  -- `base` makes — so this is exactly the set of day-rows the flag stops\n' ||
        E'  -- paying, including the duplicates a split shift produces, because those are\n' ||
        E'  -- paid twice today.\n' ||
        E'  unconf_src as (\n' ||
        E'    select sa.staff_id usid,\n' ||
        E'           coalesce(st4.payout_llc_override, f4.llc_id) as upl,\n' ||
        E'           f4.name uhome,\n' ||
        E'           sa.service_date ud\n' ||
        E'    from schedule_assignment sa\n' ||
        E'    join facility f4 on f4.id = sa.facility_id\n' ||
        E'    join staff st4 on st4.id = sa.staff_id\n' ||
        E'    where sa.service_date between s and e\n' ||
        E'      and not exists (select 1 from timecard t4\n' ||
        E'                      where t4.staff_id = sa.staff_id and t4.work_date = sa.service_date)\n' ||
        E'  ),\n' ||
        E'  -- The COUNT is over the raw rows (that is the money); the LINES are over the\n' ||
        E'  -- distinct (day, home) pairs, because naming the same shift twice in a\n' ||
        E'  -- tooltip helps nobody.\n' ||
        E'  unconf_day as (select distinct x.usid, x.upl, x.ud, x.uhome from unconf_src x),\n' ||
        E'  unconf as (\n' ||
        E'    select x.usid, x.upl, count(*)::int n from unconf_src x group by x.usid, x.upl\n' ||
        E'  ),\n' ||
        E'  unconf_l as (\n' ||
        E'    select d.usid, d.upl,\n' ||
        E'           jsonb_agg(jsonb_build_object(''date'', d.ud, ''home'', d.uhome)\n' ||
        E'                     order by d.ud, d.uhome) lines\n' ||
        E'    from unconf_day d group by d.usid, d.upl\n' ||
        E'  ),\n' ||
        E'  -- ── UNAPPROVED: a time report EXISTS and is pending or rejected ──────────\n' ||
        E'  -- Driven off the timecard, not the schedule board: a report filed for a day\n' ||
        E'  -- nobody scheduled is stuck in exactly the same way and the board would not\n' ||
        E'  -- show it. Restricted to what WOULD have been a paid day had it been approved\n' ||
        E'  -- — regular, not time off — so the three counts read against each other\n' ||
        E'  -- honestly. ''paid'' and ''approved'' are deliberately NOT here.\n' ||
        E'  unappr_src as (\n' ||
        E'    select t5.id utid,\n' ||
        E'           t5.staff_id nsid,\n' ||
        E'           coalesce(st5.payout_llc_override, f5.llc_id) as npl,\n' ||
        E'           f5.name nhome,\n' ||
        E'           t5.work_date nd,\n' ||
        E'           t5.status nstat\n' ||
        E'    from timecard t5\n' ||
        E'    join facility f5 on f5.id = t5.facility_id\n' ||
        E'    join staff st5 on st5.id = t5.staff_id\n' ||
        E'    where t5.work_date between s and e\n' ||
        E'      and t5.status in (''pending'',''rejected'')\n' ||
        E'      and coalesce(t5.is_time_off,false) = false\n' ||
        E'      and coalesce(t5.pay_code,''regular'') = ''regular''\n' ||
        E'  ),\n' ||
        E'  unappr as (\n' ||
        E'    select x.nsid, x.npl, count(*)::int n,\n' ||
        E'           jsonb_agg(jsonb_build_object(''date'', x.nd, ''home'', x.nhome, ''status'', x.nstat)\n' ||
        E'                     order by x.nd, x.nhome) lines\n' ||
        E'    from unappr_src x group by x.nsid, x.npl\n' ||
        E'  ),\n' ||
        E'  -- ── The (worker, company) pairs with NOTHING to attach a count to ────────\n' ||
        E'  -- Every day of theirs is an unapproved report, so they are in neither branch\n' ||
        E'  -- of the union and have no row at all. Zero in every money column: this\n' ||
        E'  -- branch reports, it never pays, and it reads none of ranked''s money CTEs.\n' ||
        E'  -- Unconfirmed pairs are included for completeness but cannot arise — a\n' ||
        E'  -- `sched` day always produces a ranked row, at weight 0 or 1.\n' ||
        E'  orphan as (\n' ||
        E'    select p.psid, p.ppl from (\n' ||
        E'      select u.usid psid, u.upl ppl from unconf u\n' ||
        E'      union select a.nsid, a.npl from unappr a\n' ||
        E'    ) p\n' ||
        E'    where p.ppl is not null\n' ||
        E'      and not exists (select 1 from ranked r2 where r2.sid = p.psid and r2.pl = p.ppl)\n' ||
        E'  ),\n' ||
        E'  supp_src as (\n',
       1),

      -- ── append the counts to the worker branch, and add the report-only branch
      ('append the counts to the worker branch, and add the report-only branch',
       E'         coalesce(adj.lines, ''[]''::jsonb)\n' ||
        E'  from ranked r\n' ||
        E'  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl\n' ||
        E'  left join adj on adj.asid = r.sid and adj.pl = r.pl\n' ||
        E'  left join open_agg og on og.osid = r.sid and og.opl = r.pl\n' ||
        E'\n' ||
        E'  union all\n',
       E'         coalesce(adj.lines, ''[]''::jsonb),\n' ||
        E'         r.ad,\n' ||
        E'         coalesce(uc.n, 0),\n' ||
        E'         coalesce(ucl.lines, ''[]''::jsonb),\n' ||
        E'         coalesce(un.n, 0),\n' ||
        E'         coalesce(un.lines, ''[]''::jsonb),\n' ||
        E'         v_require\n' ||
        E'  from ranked r\n' ||
        E'  left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl\n' ||
        E'  left join adj on adj.asid = r.sid and adj.pl = r.pl\n' ||
        E'  left join open_agg og on og.osid = r.sid and og.opl = r.pl\n' ||
        E'  left join unconf   uc  on uc.usid  = r.sid and uc.upl  = r.pl\n' ||
        E'  left join unconf_l ucl on ucl.usid = r.sid and ucl.upl = r.pl\n' ||
        E'  left join unappr   un  on un.nsid  = r.sid and un.npl  = r.pl\n' ||
        E'\n' ||
        E'  union all\n' ||
        E'\n' ||
        E'  -- The report-only row: a worker whose whole period is unapproved reports.\n' ||
        E'  -- ZERO in every money column, which is what makes it safe — it cannot move a\n' ||
        E'  -- subtotal, and it touches none of ranked, primary_row, ln, adj or supp, so\n' ||
        E'  -- it cannot move an attachment either. It exists so that "this person is\n' ||
        E'  -- being paid nothing" is something the screen SAYS rather than something the\n' ||
        E'  -- reader has to notice.\n' ||
        E'  select o.psid,\n' ||
        E'         st6.first_name || '' '' || st6.last_name,\n' ||
        E'         nullif(array_to_string(st6.aka_names, '', ''), ''''),\n' ||
        E'         o.ppl,\n' ||
        E'         null::text,\n' ||
        E'         0::bigint,\n' ||
        E'         null::numeric,\n' ||
        E'         0::numeric,\n' ||
        E'         0::numeric,\n' ||
        E'         0::numeric,\n' ||
        E'         0::numeric,\n' ||
        E'         st6.payment_method,\n' ||
        E'         false,\n' ||
        E'         null::text,\n' ||
        E'         false,\n' ||
        E'         0,\n' ||
        E'         null::date[],\n' ||
        E'         false,\n' ||
        E'         null::text,\n' ||
        E'         ''[]''::jsonb,\n' ||
        E'         0::bigint,\n' ||
        E'         coalesce(uc2.n, 0),\n' ||
        E'         coalesce(ucl2.lines, ''[]''::jsonb),\n' ||
        E'         coalesce(un2.n, 0),\n' ||
        E'         coalesce(un2.lines, ''[]''::jsonb),\n' ||
        E'         v_require\n' ||
        E'  from orphan o\n' ||
        E'  join staff st6 on st6.id = o.psid\n' ||
        E'  left join unconf   uc2  on uc2.usid  = o.psid and uc2.upl  = o.ppl\n' ||
        E'  left join unconf_l ucl2 on ucl2.usid = o.psid and ucl2.upl = o.ppl\n' ||
        E'  left join unappr   un2  on un2.nsid  = o.psid and un2.npl  = o.ppl\n' ||
        E'\n' ||
        E'  union all\n',
       1),

      -- ── a supplemental line carries zero in all three day counts
      ('a supplemental line carries zero in all three day counts',
       E'         x.lines\n' ||
        E'  from supp x\n' ||
        E'  join staff st3 on st3.id = x.asid\n' ||
        E'\n' ||
        E'  order by 2, 4, 18;\n',
       E'         x.lines,\n' ||
        E'         0::bigint,\n' ||
        E'         0,\n' ||
        E'         ''[]''::jsonb,\n' ||
        E'         0,\n' ||
        E'         ''[]''::jsonb,\n' ||
        E'         v_require\n' ||
        E'  from supp x\n' ||
        E'  join staff st3 on st3.id = x.asid\n' ||
        E'\n' ||
        E'  order by 2, 4, 18;\n',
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
    -- Length must move by exactly the arithmetic of the substitution. Anything
    -- else means replace() touched something unintended.
    IF length(v_next) <> v_len + r.expected * (length(r.replacement) - length(r.needle)) THEN
      RAISE EXCEPTION 'Patch [%] changed the definition length unexpectedly', r.label;
    END IF;

    v_def := v_next;
    RAISE NOTICE 'patched: %', r.label;
  END LOOP;

  -- ── EVERYTHING THAT MUST HAVE SURVIVED THE SURGERY ────────────────────────
  -- Asserted on the derived text BEFORE it is executed, so a needle that ate
  -- something it should not have cannot reach the database.
  IF position('least(l.installment_amount, l.balance_remaining) amt' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: least(l.installment_amount, l.balance_remaining) amt';
  END IF;
  IF position('and l.balance_remaining > 0' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: and l.balance_remaining > 0';
  END IF;
  IF position('and (l.first_period_start is null or l.first_period_start <= s)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: and (l.first_period_start is null or l.first_period_start <= s)';
  END IF;
  IF position('supp_src as (' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: supp_src as (';
  END IF;
  IF position('order by 2, 4, 18;' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: order by 2, 4, 18;';
  END IF;
  IF position('Unapplied from the ' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: Unapplied from the ';
  END IF;
  IF position('not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)';
  END IF;
  IF position('from public.payout_unsettled_days(s, e) u' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: from public.payout_unsettled_days(s, e) u';
  END IF;
  IF position('where u.open_timecard or u.service_date < v_today' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: where u.open_timecard or u.service_date < v_today';
  END IF;
  IF position('count(distinct (x.ofid, x.od))::int as n' in v_def) = 0 THEN
    RAISE EXCEPTION 'the patched definition lost: count(distinct (x.ofid, x.od))::int as n';
  END IF;

  -- The three loan expressions must be present in the NEW text exactly as many
  -- times as they were in the live one. Not merely present — unmoved.
  IF (length(v_def)    - length(replace(v_def,    'least(l.installment_amount, l.balance_remaining) amt', ''))) <>
     (length(v_before) - length(replace(v_before, 'least(l.installment_amount, l.balance_remaining) amt', ''))) THEN
    RAISE EXCEPTION 'the loan cap changed count during the patch';
  END IF;

  -- ── THE ACL AND THE COMMENT, CAPTURED BEFORE THE DROP TAKES THEM ──────────
  SELECT coalesce(string_agg(
           format('GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO %s;',
                  CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                       ELSE quote_ident(pg_get_userbyid(a.grantee)) END), ' '), '')
    INTO v_acl
    FROM pg_proc p, aclexplode(p.proacl) a
   WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE';

  -- CREATE OR REPLACE cannot change a return type and this adds six columns, so
  -- the DROP is unavoidable. The text about to be executed is the live
  -- function's own definition with the eight asserted substitutions applied.
  DROP FUNCTION public.get_period_payout_preview(date, date);
  EXECUTE v_def;

  IF v_acl <> '' THEN
    EXECUTE v_acl;
    RAISE NOTICE 'replayed the ACL the DROP took: %', v_acl;
  ELSE
    -- proacl was NULL, i.e. the function had only the default EXECUTE to
    -- PUBLIC. Recreating it restores exactly that, so there is nothing to
    -- replay — but say so rather than leaving it ambiguous.
    RAISE NOTICE 'no explicit ACL to replay — the function had default privileges';
  END IF;

  RAISE NOTICE 'get_period_payout_preview: % chars -> % chars', length(v_before), length(v_def);
END
$patch$;

-- ---------------------------------------------------------------------------
-- Belt and braces: read it back out of the catalog and prove it kept everything
-- ---------------------------------------------------------------------------
-- The patch loop already guarantees this arithmetically, but a loud assertion
-- against the RECREATED function costs nothing and names exactly what a
-- careless future re-emit would destroy.
DO $verify$
DECLARE d text; v_acl text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO d
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_period_payout_preview'
     AND pg_get_function_identity_arguments(p.oid) = 'p_start date, p_end date';

  IF d IS NULL THEN RAISE EXCEPTION 'get_period_payout_preview did not survive the recreate'; END IF;

  -- 20260905140200's work — the whole reason this migration is surgery.
  IF d NOT LIKE '%least(l.installment_amount, l.balance_remaining)%' THEN
    RAISE EXCEPTION 'REVERTED the loan over-collection cap'; END IF;
  IF d NOT LIKE '%and l.balance_remaining > 0%' THEN
    RAISE EXCEPTION 'REVERTED the balance_remaining > 0 guard'; END IF;
  IF d NOT LIKE '%l.first_period_start is null or l.first_period_start <= s%' THEN
    RAISE EXCEPTION 'REVERTED the first_period_start guard'; END IF;

  -- 20260905120100's work.
  IF d NOT LIKE '%supplemental boolean, supplemental_note text, adjustment_lines jsonb%' THEN
    RAISE EXCEPTION 'lost the supplemental columns'; END IF;
  IF d NOT LIKE '%supp_src as (%' THEN RAISE EXCEPTION 'lost the supplemental branch'; END IF;
  IF d NOT LIKE '%Unapplied from the %' THEN RAISE EXCEPTION 'lost the supplemental note'; END IF;
  IF d NOT LIKE '%order by 2, 4, 18;%' THEN RAISE EXCEPTION 'lost the ORDER BY'; END IF;

  -- This migration's own work.
  IF d NOT LIKE '%approved_days bigint, unconfirmed_days integer%' THEN
    RAISE EXCEPTION 'did not gain the day-confirmation columns'; END IF;
  IF d NOT LIKE '%case when v_require then 0 else 1 end from sched%' THEN
    RAISE EXCEPTION 'the flag is not applied as a weight'; END IF;

  -- The ACL came back.
  SELECT string_agg(pg_get_userbyid(a.grantee)::text, ',' ORDER BY pg_get_userbyid(a.grantee)::text)
    INTO v_acl
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace, aclexplode(p.proacl) a
   WHERE n.nspname = 'public' AND p.proname = 'get_period_payout_preview'
     AND a.privilege_type = 'EXECUTE';
  IF coalesce(v_acl, '') NOT LIKE '%authenticated%' THEN
    RAISE EXCEPTION 'the ACL was not replayed — authenticated cannot execute the preview'; END IF;

  RAISE NOTICE 'verified: loan caps, supplemental branch, ORDER BY, new columns and ACL all intact';
END
$verify$;

COMMENT ON FUNCTION public.get_period_payout_preview(date, date) IS
  'Per-worker payout preview for a pay period, one row per (worker, paying LLC). '
  'Adjustments and loan installments attach to the row for THEIR OWN llc_id; '
  'money with no llc_id — or whose llc_id has no row this period — falls back to '
  'the LLC that gave the worker the most days and sets llc_unassigned. A loan '
  'installment is capped at the balance still owed and never starts before '
  'first_period_start. DAY CONFIRMATION: approved_days counts days behind an '
  'approved time report, unconfirmed_days counts scheduled days with NO report '
  'at all, and unapproved_days counts reports that exist but are pending or '
  'rejected — each with lines naming the home and the date. '
  'app_config.payout_require_approved_timecard (default off) decides whether an '
  'unconfirmed day still pays: OFF is the historical behaviour, where the '
  'schedule board acts as the pay record; ON gives it zero days and zero '
  'dollars. The flag is returned as require_approved so a screen never reads it '
  'separately and disagrees with the amounts it is showing. day_source, '
  'open_days and open_dates are unchanged. SUPPLEMENTAL rows carry zero in all '
  'three day counts. A row with 0 days and 0 in every money column is a worker '
  'whose whole period is unapproved reports: it reports, it never pays.';


-- ---------------------------------------------------------------------------
-- get_payout_runs.unconfirmed_days counted the wrong thing
-- ---------------------------------------------------------------------------
-- ⚠️ A LIVE DEFECT, independent of the flag and wrong today. get_payout_runs
-- aggregates the preview with
--
--     sum(case when pv.day_source = 'timecard' then 0 else coalesce(pv.days,0) end)
--
-- but day_source is ONE LABEL FOR THE WHOLE ROW. A 'mixed' row — a worker with
-- some signed days and some unsigned ones — is not 'timecard', so EVERY one of
-- its days is counted as unconfirmed. Measured on 2026-09-07 for
-- 2026-08-22-2026-09-04: the run list reads 56 unconfirmed days where the true
-- figure is 12, over-stating by 44 ALREADY-SIGNED days across five companies:
--
--     LLC-0003   14 shown,  1 true   (Mereoni Rakula: 14 days, 1 unsigned)
--     LLC-0005   14 shown,  1 true   (Corletta Hudson)
--     LLC-0010   14 shown,  4 true   (Atelaite Peti)
--     LLC-0009   10 shown,  4 true   (Rupeni Nakauciri, Jone Tunidau)
--     LLC-0012    4 shown,  2 true   (Pene Rokovada)
--
-- Both counts now come STRAIGHT off the preview's own per-row columns, which
-- this migration has just added, so the run list, the run detail and the payout
-- preview report the same period identically BY CONSTRUCTION — one source, not
-- three expressions that happen to agree. unapproved_reports moves to the same
-- source: pending_tc counted only 'pending' (never 'rejected') and ignored
-- pay_code, so it disagreed with the preview on both counts.
--
-- No DROP here. The return type does not change, so CREATE OR REPLACE applies
-- in place and keeps the ACL — exactly the 20260905140200 pattern.
DO $runs$
DECLARE
  r       record;
  v_oid   oid;
  v_def   text;
  v_next  text;
  v_code  text;   -- v_def with its COMMENT LINES REMOVED; see the must-be-gone check
  v_n_old int;
  v_n_new int;
  v_len   int;
BEGIN
  SELECT p.oid INTO v_oid
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_payout_runs'
     AND pg_get_function_identity_arguments(p.oid) = 'p_period_start date, p_period_end date';

  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'public.get_payout_runs(date, date) does not exist — refusing to patch a function that is not there';
  END IF;

  v_def := pg_get_functiondef(v_oid);

  IF v_def LIKE '%pv.unconfirmed_days%' THEN
    RAISE NOTICE 'get_payout_runs already reads the preview day counts — left alone';
    RETURN;
  END IF;

  -- Ordering made explicit rather than implicit: this reads columns the block
  -- above adds. Without them the CREATE would fail anyway, but with a far less
  -- useful message.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'get_period_payout_preview'
       AND pg_get_function_result(p.oid) LIKE '%unconfirmed_days%') THEN
    RAISE EXCEPTION 'get_period_payout_preview does not expose unconfirmed_days yet — the block above must run first';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      -- ── both day counts come off the preview rows, per row
      ('both day counts come off the preview rows, per row',
       E'  with pv as (select v.paying_llc, v.days, v.net_payout, v.day_source, v.llc_unassigned\n' ||
        E'              from get_period_payout_preview(p_period_start, p_period_end) v),\n' ||
        E'  pv_agg as (select pv.paying_llc llc, count(*) workers, sum(coalesce(pv.net_payout,0)) net,\n' ||
        E'             sum(case when pv.day_source=''timecard'' then 0 else coalesce(pv.days,0) end) unconfirmed,\n' ||
        E'             count(*) filter (where pv.llc_unassigned) unassigned from pv group by pv.paying_llc),\n' ||
        E'  pending_tc as (select coalesce(st.payout_llc_override, f.llc_id) llc, count(*) n\n' ||
        E'                 from timecard t join facility f on f.id=t.facility_id join staff st on st.id=t.staff_id\n' ||
        E'                 where t.work_date between p_period_start and p_period_end and t.status=''pending''\n' ||
        E'                   and coalesce(t.is_time_off,false)=false group by 1),\n',
       E'  with pv as (select v.paying_llc, v.net_payout, v.llc_unassigned,\n' ||
        E'                     v.unconfirmed_days, v.unapproved_days\n' ||
        E'              from get_period_payout_preview(p_period_start, p_period_end) v),\n' ||
        E'  -- ⚠️ THE OLD EXPRESSION COUNTED EVERY DAY OF A PARTLY-UNCONFIRMED WORKER.\n' ||
        E'  --     sum(case when pv.day_source=''timecard'' then 0 else coalesce(pv.days,0) end)\n' ||
        E'  -- day_source is one label for the whole row, so a ''mixed'' row — 13 signed\n' ||
        E'  -- days and 1 unsigned — contributed all 14. On 2026-08-22-2026-09-04 that\n' ||
        E'  -- read 56 across 6 workers where the true figure is 12: Atelaite Peti alone\n' ||
        E'  -- counted 14 for 4 unconfirmed days. Both counts now come STRAIGHT off the\n' ||
        E'  -- preview''s own per-row columns, so this screen and the payout preview\n' ||
        E'  -- cannot report the same period differently — by construction, not by two\n' ||
        E'  -- expressions happening to agree.\n' ||
        E'  pv_agg as (select pv.paying_llc llc, count(*) workers, sum(coalesce(pv.net_payout,0)) net,\n' ||
        E'             sum(coalesce(pv.unconfirmed_days,0)) unconfirmed,\n' ||
        E'             sum(coalesce(pv.unapproved_days,0)) unapproved,\n' ||
        E'             count(*) filter (where pv.llc_unassigned) unassigned from pv group by pv.paying_llc),\n',
       1),

      -- ── the unapproved count, from the same source as the unconfirmed one
      ('the unapproved count, from the same source as the unconfirmed one',
       E'         coalesce(ptc.n,0), coalesce(pv_agg.unassigned,0)\n',
       E'         coalesce(pv_agg.unapproved,0), coalesce(pv_agg.unassigned,0)\n',
       1),

      -- ── pending_tc is gone, and so is its join
      ('pending_tc is gone, and so is its join',
       E'  left join pending_tc ptc on ptc.llc = coalesce(pv_agg.llc, runs.llc_id)\n',
       E'  -- (pending_tc and this join are gone: the unapproved count is pv_agg''s now.\n' ||
        E'  --  It also counted only ''pending'', never ''rejected'', and ignored pay_code,\n' ||
        E'  --  so it disagreed with the preview on both. A worker whose WHOLE period is\n' ||
        E'  --  unapproved reports still reaches pv_agg — the preview emits a zero-money\n' ||
        E'  --  row for them rather than leaving them out.)\n',
       1)
    ) AS t(label, needle, replacement, expected)
  LOOP
    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.get_payout_runs [%]: expected % occurrence(s), found %. The live function is not what this migration was written against.',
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
    RAISE NOTICE 'patched get_payout_runs: %', r.label;
  END LOOP;

  -- What must have survived.
  IF position('full outer join runs on runs.llc_id = pv_agg.llc' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_payout_runs lost: full outer join runs on runs.llc_id = pv_agg.llc';
  END IF;
  IF position('where coalesce(pv_agg.llc, runs.llc_id) is not null order by 2;' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_payout_runs lost: where coalesce(pv_agg.llc, runs.llc_id) is not null order by 2;';
  END IF;
  IF position('count(*) filter (where coalesce(e.payment_status,''pending'')<>''pending'') paid_n' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_payout_runs lost: count(*) filter (where coalesce(e.payment_status,''pending'')<>''pending'') paid_n';
  END IF;
  IF position('coalesce(pv_agg.workers,0), coalesce(pv_agg.net,0), coalesce(pv_agg.unconfirmed,0),' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_payout_runs lost: coalesce(pv_agg.workers,0), coalesce(pv_agg.net,0), coalesce(pv_agg.unconfirmed,0),';
  END IF;

  -- The broken expression must be gone, not merely outnumbered.
  --
  -- ⚠️ THIS IS ASSERTED ON THE CODE, WITH COMMENT LINES STRIPPED, AND IT HAS TO
  -- BE. The replacement above deliberately QUOTES the old expression in a
  -- comment, to explain what was wrong:
  --
  --       --     sum(case when pv.day_source='timecard' then 0 else ... end)
  --
  -- so a naive search of the whole definition finds the comment, concludes the
  -- patch failed, and rolls back a migration that in fact applied perfectly.
  -- That is exactly what happened on the 2026-09-11 03:30 UTC production
  -- deploy: all three needles applied, the function came out byte-for-byte the
  -- expected 3,557 characters, and this line then refused it.
  --
  -- The rule: a must-be-ABSENT assertion reads v_code, never v_def. A
  -- must-be-PRESENT assertion may read either — a comment cannot make one of
  -- those pass when the code is missing, only the reverse.
  v_code := (SELECT coalesce(string_agg(ln, E'\n'), '')
               FROM unnest(string_to_array(v_def, E'\n')) AS ln
              WHERE ltrim(ln) NOT LIKE '--%');

  IF position('sum(case when pv.day_source' in v_code) <> 0 THEN
    RAISE EXCEPTION 'the day_source-based unconfirmed sum is still there (found in CODE, not a comment)';
  END IF;

  -- CREATE OR REPLACE: the return type is unchanged, so this applies in place
  -- and the ACL is untouched.
  EXECUTE v_def;
  RAISE NOTICE 'get_payout_runs: % chars patched in place', length(v_def);
END
$runs$;

DO $runs_verify$
DECLARE d text; d_code text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO d
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_payout_runs'
     AND pg_get_function_identity_arguments(p.oid) = 'p_period_start date, p_period_end date';

  IF d NOT LIKE '%sum(coalesce(pv.unconfirmed_days,0)) unconfirmed%' THEN
    RAISE EXCEPTION 'get_payout_runs is not reading the preview unconfirmed count'; END IF;
  IF d NOT LIKE '%sum(coalesce(pv.unapproved_days,0)) unapproved%' THEN
    RAISE EXCEPTION 'get_payout_runs is not reading the preview unapproved count'; END IF;
  -- Same trap as the block above: the replacement's own comment says
  -- "(pending_tc and this join are gone: ...)", so LIKE '%pending_tc%' over the
  -- whole definition matches the explanation rather than surviving code.
  d_code := (SELECT coalesce(string_agg(ln, E'\n'), '')
               FROM unnest(string_to_array(d, E'\n')) AS ln
              WHERE ltrim(ln) NOT LIKE '--%');
  IF d_code LIKE '%pending_tc%' THEN
    RAISE EXCEPTION 'pending_tc survived in CODE — the unapproved count still has two sources'; END IF;
  IF d NOT LIKE '%full outer join runs on runs.llc_id = pv_agg.llc%' THEN
    RAISE EXCEPTION 'get_payout_runs lost its full outer join'; END IF;

  RAISE NOTICE 'verified: get_payout_runs counts unconfirmed and unapproved days off the preview rows';
END
$runs_verify$;

COMMENT ON FUNCTION public.get_payout_runs(date, date) IS
  'One row per LLC with payout activity in a pay period: its run (when built), '
  'the draft numbers from get_period_payout_preview, and how much of it is '
  'settled. unconfirmed_days and unapproved_reports are SUMS OF THE PREVIEW''S '
  'OWN PER-ROW COUNTS, never re-derived here — day_source is one label for a '
  'whole row, and summing days by it counted every day of a partly-unconfirmed '
  'worker (56 where the truth was 12 on 2026-08-22-2026-09-04). This screen and '
  'the payout preview therefore agree by construction.';

NOTIFY pgrst, 'reload schema';
