-- THE FOUR DEFECTS, ON THE TEXT PRODUCTION RUNS. Loaded after 01_fixture.sql and
-- 00_live_generate_disbursement_batch.sql (checksummed against production),
-- BEFORE the migration. Every assertion here describes what is wrong today; each
-- one is inverted in 03_behaviour.sql.
--
-- THE FINGERPRINT. This takes a DRY RUN of a real payout run and records it. Every
-- write in generate_disbursement_batch is behind `if not p_dry_run then` — all six
-- write sites read and confirmed on 2026-09-19 — so a dry run computes the entire
-- batch and touches nothing. 03_behaviour.sql takes the same dry run after the
-- migration and diffs the two, line by line and to the cent.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select '--- BEFORE: a dry run of 09/05–09/18 ---' as t;
select e->>'staff' as worker, e->>'basis' as basis, e->>'facility' as home,
       e->>'rate' as rate, e->>'days' as days, e->>'gross' as gross, e->>'net' as net
  from jsonb_array_elements(
         (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) -> 'entries')) e
 order by 1, 2, 3;

select '--- BEFORE: the run totals ---' as t;
select r->>'entry_count' entry_count, r->>'total_gross' total_gross,
       r->>'total_adjustments' total_adjustments, r->>'total_net' total_net
  from (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) r) x;

-- The fingerprint is ORDER-INSENSITIVE on purpose: neither driving query has an
-- ORDER BY today, so the order entries are numbered in is whatever the plan
-- produced. Sorting before hashing means the comparison in 03 is about money and
-- line count, never about a plan choice. seq and entry_id are excluded for the
-- same reason (entry_id is null in a dry run anyway).
insert into proof_snapshot (k, v)
select 'dry_run_entries',
       md5(string_agg(
         concat_ws('|', e->>'staff_id', e->>'basis', e->>'facility', e->>'llc',
                        e->>'rate', e->>'days', e->>'factor', e->>'gross',
                        e->>'adjustments', e->>'net'),
         E'\n' order by concat_ws('|', e->>'staff_id', e->>'basis', e->>'facility',
                                       e->>'llc', e->>'gross')))
  from jsonb_array_elements(
         (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) -> 'entries')) e;

insert into proof_snapshot (k, v)
select 'dry_run_totals',
       concat_ws('|', r->>'entry_count', r->>'total_gross', r->>'total_adjustments', r->>'total_net')
  from (select generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true) r) x;

select '--- BEFORE: fingerprint ---' as t, k, v from proof_snapshot order by k;

do $$
declare j jsonb; e jsonb; n int; v_rate numeric; v_gross numeric;
begin
  j := generate_disbursement_batch('2026-09-05','2026-09-18', null, false, true);

  -- ── 1. THE DAILY BRANCH READS A TERMINATED ROLE ROW ──────────────────────
  -- $150 on the staff record, $999 on a TERMINATED role assignment. The engine
  -- has no status filter, so 2 days price at $1,998 instead of $300.
  select (x->>'rate')::numeric, (x->>'gross')::numeric into v_rate, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a1';
  if v_rate <> 999 or v_gross <> 1998 then
    raise exception 'BEFORE/1: expected the terminated row''s $999 to price 2 days at $1,998, got % / %', v_rate, v_gross;
  end if;
  raise notice 'CONFIRMED 1: NO status filter — a TERMINATED role row prices the run at $999/day, $1,998 for 2 days (should be $150 / $300)';

  -- ── 2. A NON-DETERMINISTIC PICK AMONG DUPLICATE ACTIVE ROWS ──────────────
  -- Two active rows, $160 and $180. SELECT … INTO has no aggregation and no
  -- ORDER BY, so the engine may pay either. The screens use max() = $180. What
  -- is provable here is that the engine is NOT bound to the screens' answer.
  select (x->>'rate')::numeric into v_rate
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a2';
  if v_rate not in (160, 180) then
    raise exception 'BEFORE/2: expected the engine to pick one of the duplicate rows (160 or 180), got %', v_rate;
  end if;
  if v_rate is distinct from (select r.pay_rate from payout_rate_at_home() r
                               where r.staff_id = 'aaaaaaaa-0000-4000-8000-0000000000a2'
                                 and r.facility_id = '11111111-0000-4000-8000-000000000020') then
    raise notice 'CONFIRMED 2: the engine paid $% where the shared definition (and both screens) say $180 — they DISAGREE', v_rate;
  else
    raise notice 'CONFIRMED 2: the engine happened to pick $% this time — nothing binds it to that; there is no aggregation and no ORDER BY', v_rate;
  end if;
  -- The days must not have doubled either way: that part was never broken here.
  select (x->>'days')::numeric into v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a2';
  if v_gross <> 2 then
    raise exception 'BEFORE/2: the duplicate rows must not fan out the DAY count (days come from the pre-aggregated rec), got %', v_gross;
  end if;

  -- ── 3. A STALE BASIS ON AN INACTIVE ROW SKIPS THE WORKER ENTIRELY ────────
  -- $170/day, marked 'daily' on the staff record. A TERMINATED role row says
  -- 'monthly', the engine reads it, hits `continue`, and the worker is not in the
  -- run at all: no line, no warning, no money.
  select count(*) into n from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a3';
  if n <> 0 then
    raise exception 'BEFORE/3: expected the worker to be SKIPPED out of the run by the stale basis, found % line(s)', n;
  end if;
  raise notice 'CONFIRMED 3: a ''monthly'' on a TERMINATED role row drops the worker out of the run — 0 lines, $0, silently';

  -- ── 4. THE MONTHLY BRANCH PAYS TWICE ─────────────────────────────────────
  -- Two active is_primary rows → two loop iterations → two entries. At
  -- semimonthly that is $1,000 + $1,200 = $2,200 for one person.
  select count(*), sum((x->>'gross')::numeric) into n, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a4';
  if n <> 2 or v_gross <> 2200 then
    raise exception 'BEFORE/4: expected TWO monthly lines totalling $2,200, got % line(s) totalling %', n, v_gross;
  end if;
  raise notice 'CONFIRMED 4: two active is_primary rows → TWO disbursement lines for one worker, $1,000 + $1,200 = $2,200 (should be ONE line of $1,200)';

  -- ── 5. THE CONTROLS, RECORDED SO 03 CAN PROVE THEY DID NOT MOVE ──────────
  select (x->>'rate')::numeric, (x->>'gross')::numeric into v_rate, v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a5';
  if v_rate <> 160 or v_gross <> 480 then
    raise exception 'BEFORE/5: control expected 3 days @ $160 = $480, got % / %', v_rate, v_gross;
  end if;
  select (x->>'net')::numeric into v_gross
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a5';
  if v_gross <> 430 then
    raise exception 'BEFORE/5: control net after the -$50 adjustment should be $430, got %', v_gross;
  end if;
  select (x->>'rate')::numeric into v_rate
    from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a6';
  if v_rate <> 200 then
    raise exception 'BEFORE/5: role-only control expected $200 (the engine already read sra.pay_rate), got %', v_rate;
  end if;
  select count(*) into n from jsonb_array_elements(j->'entries') x
   where x->>'staff_id' = 'aaaaaaaa-0000-4000-8000-0000000000a7' and x->>'basis' = 'adjustment_only';
  if n <> 1 then
    raise exception 'BEFORE/5: expected 1 adjustment-only line, got %', n;
  end if;
  raise notice 'CONFIRMED 5: controls — $160/$480 with a -$50 adjustment to $430, role-only $200, 1 adjustment-only line';

  -- ── 6. THE DRY RUN WROTE NOTHING ─────────────────────────────────────────
  select count(*) into n from disbursement_batch;
  if n <> 0 then raise exception 'BEFORE/6: the dry run inserted % batch row(s) — it must write nothing', n; end if;
  select count(*) into n from disbursement_entry;
  if n <> 0 then raise exception 'BEFORE/6: the dry run inserted % entry row(s)', n; end if;
  select count(*) into n from staff_payroll_adjustment where applied;
  if n <> 0 then raise exception 'BEFORE/6: the dry run marked % adjustment(s) applied', n; end if;
  select count(*) into n from timecard where status = 'paid';
  if n <> 0 then raise exception 'BEFORE/6: the dry run marked % timecard(s) paid', n; end if;
  raise notice 'CONFIRMED 6: the dry run wrote NOTHING — no batch, no entry, no applied adjustment, no paid timecard';

  -- ── 7. payout_rate_type_at_home does not exist yet ───────────────────────
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'payout_rate_type_at_home';
  if n <> 0 then
    raise exception 'BEFORE/7: payout_rate_type_at_home already exists — this is not a pre-migration database';
  end if;
  raise notice 'CONFIRMED 7: there is no shared pay-basis definition yet';
end $$;
