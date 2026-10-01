-- THE REPORTED DEFECT, ON THE TEXT PRODUCTION RUNS. Loaded after 01_fixture.sql
-- and 00a/00b_live_*.sql (both checksummed against production), BEFORE the
-- migration. Every assertion here describes what is wrong today; each one is
-- inverted in 03_behaviour.sql.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = notice;

select '--- BEFORE: the two functions, side by side ---' as t;
select s.first_name as worker,
       o.days   as out_days, o.rate as out_rate, o.gross as out_gross,
       p.days   as pre_days, p.rate as pre_rate, p.gross as pre_gross,
       p.rate_missing as pre_rate_missing
  from staff s
  left join get_outstanding_payouts() o on o.staff_id = s.id
  left join get_period_payout_preview('2026-08-22','2026-09-04') p on p.out_staff_id = s.id
 order by s.first_name;

-- How much of the live rate data the preview cannot see at all.
select '--- BEFORE: where the rates actually live ---' as t;
select count(*) filter (where sra.pay_rate is not null) as active_role_rows_with_a_rate,
       count(*) filter (where sra.pay_rate is not null
                          and st.pay_rate is null)      as rates_the_preview_cannot_see
  from staff_role_assignment sra join staff st on st.id = sra.staff_id
 where sra.status = 'active';

-- ── THE FINGERPRINT ────────────────────────────────────────────────────────
-- Every column of every row get_outstanding_payouts returns, hashed. 03 hashes
-- it again after the migration and refuses if it moved. get_outstanding_payouts
-- is supposed to be OUTPUT-IDENTICAL through this change: it already resolved
-- the rate correctly, it is only having that resolution moved into a function.
insert into proof_snapshot (k, v)
select 'outstanding_all_rows', md5(string_agg(row_to_json(o)::text, '|' order by row_to_json(o)::text))
  from get_outstanding_payouts() o;
select '--- BEFORE: get_outstanding_payouts fingerprint ---' as t, v from proof_snapshot
 where k = 'outstanding_all_rows';

do $$
declare o record; p record; n int;
begin
  -- ── 1. THE REGRESSION. A rate entered ONLY on the role assignment. ────────
  -- Outstanding prices her. The preview calls her rate "missing" and prices her
  -- days to nothing. Same worker, same period, same company.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000a');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000a';

  if o.rate <> 160 or o.gross <> 320 or o.days <> 2 then
    raise exception 'BEFORE/1: expected Outstanding to price the role-only worker 2 @ $160 = $320, got % @ % = %',
      o.days, o.rate, o.gross;
  end if;
  if p.rate is not null or p.gross is not null or p.rate_missing is not true then
    raise exception 'BEFORE/1: expected the preview to report rate_missing with NULL rate and gross, got rate % gross % rate_missing %',
      p.rate, p.gross, p.rate_missing;
  end if;
  raise notice 'CONFIRMED 1: role-only rate → Outstanding $320, preview "missing pay rate" and no gross';

  -- ── 2. A rate on BOTH. The preview reads the wrong one. ──────────────────
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000b');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000b';
  if o.rate <> 175 then
    raise exception 'BEFORE/2: expected Outstanding to use the role assignment ($175), got %', o.rate;
  end if;
  if p.rate <> 100 then
    raise exception 'BEFORE/2: expected the preview to use the stale staff record ($100), got %', p.rate;
  end if;
  raise notice 'CONFIRMED 2: rates on both → Outstanding $175, preview $100 (the staff record)';

  -- ── 3. No rate anywhere. Here the two ALREADY agree, and must keep doing so. ─
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000c');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000c';
  if o.rate is not null or p.rate is not null or p.rate_missing is not true then
    raise exception 'BEFORE/3: expected no rate on either side, got Outstanding % / preview % (missing %)',
      o.rate, p.rate, p.rate_missing;
  end if;
  raise notice 'CONFIRMED 3: no rate anywhere → both say so (rate NULL, rate_missing)';

  -- ── 4. THE FAN-OUT THE FIX MUST NOT REINTRODUCE ──────────────────────────
  -- Not a defect in either function — a demonstration of why the rate has to be
  -- aggregated before it is joined. Two ACTIVE role rows for one worker at one
  -- home turn 2 day-rows into 4 the moment the table is joined directly.
  select count(*) into n
    from timecard t
    join staff_role_assignment sra
      on sra.staff_id = t.staff_id and sra.facility_id = t.facility_id and sra.status = 'active'
   where t.staff_id = 'aaaaaaaa-0000-4000-8000-00000000000a'
     and t.work_date between '2026-08-22' and '2026-09-04';
  if n <> 4 then
    raise exception 'BEFORE/4: expected a direct join to double 2 days into 4, got %', n;
  end if;
  select count(*) into n
    from timecard t
   where t.staff_id = 'aaaaaaaa-0000-4000-8000-00000000000a'
     and t.work_date between '2026-08-22' and '2026-09-04';
  if n <> 2 then
    raise exception 'BEFORE/4: the worker is supposed to have 2 days, has %', n;
  end if;
  raise notice 'CONFIRMED 4: a DIRECT join to staff_role_assignment turns 2 days into 4 — that is the overpayment';

  -- ── 5. The preview agrees with Outstanding for a staff-record rate. ──────
  -- The case that must not move. Recorded here so 03 can prove it did not.
  select * into o from get_outstanding_payouts(null, 'aaaaaaaa-0000-4000-8000-00000000000d');
  select * into p from get_period_payout_preview('2026-08-22','2026-09-04')
   where out_staff_id = 'aaaaaaaa-0000-4000-8000-00000000000d';
  if o.rate <> 150 or p.rate <> 150 or o.gross <> 300 or p.gross <> 300 then
    raise exception 'BEFORE/5: expected both to price the staff-record worker 2 @ $150 = $300, got Outstanding % / % and preview % / %',
      o.rate, o.gross, p.rate, p.gross;
  end if;
  raise notice 'CONFIRMED 5: staff-record rate → both already agree, $150 and $300 (must not move)';

  -- ── 6. payout_rate_at_home does not exist yet. ───────────────────────────
  select count(*) into n from pg_proc p2 join pg_namespace ns on ns.oid = p2.pronamespace
   where ns.nspname = 'public' and p2.proname = 'payout_rate_at_home';
  if n <> 0 then
    raise exception 'BEFORE/6: payout_rate_at_home already exists — this is not a pre-migration database';
  end if;
  raise notice 'CONFIRMED 6: there is no shared rate definition yet';
end $$;
