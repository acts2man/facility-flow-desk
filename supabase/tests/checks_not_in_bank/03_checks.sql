-- Behaviour proof for public.checks_not_in_bank_report. Every check raises on failure.
\set ON_ERROR_STOP 1
create temp table counts_before as
  select (select count(*) from accounting_payment) p, (select count(*) from bank_transaction) b,
         (select md5(string_agg(t::text, '|' order by t.id)) from accounting_payment t) ph,
         (select md5(string_agg(t::text, '|' order by t.id)) from bank_transaction t) bh;
grant select on counts_before to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
create temp table r as select * from public.checks_not_in_bank_report('2026-10-01', '2026-12-30', null, true);

do $$
declare v_status text; v_amt numeric; v_n int; v text;
begin
  -- not returned: tied (1001), cash not deposited (1002), soft-deleted (1013), ACH (1014), older lookback check (1016)
  select count(*) into v_n from r where check_number in ('1001','1002','1013','1014','1016');
  if v_n <> 0 then raise exception 'FAIL excluded rows returned: %', v_n; end if;

  select status into v_status from r where check_number = '1003';
  if v_status is distinct from 'amount_match' then raise exception 'FAIL 1003 %', v_status; end if;
  if (select bank_transaction_id from r where check_number = '1003') <> 'b0000000-0000-0000-0000-000000000003'
    then raise exception 'FAIL 1003 bank'; end if;
  if not (select has_photo from r where check_number = '1003') then raise exception 'FAIL 1003 photo'; end if;
  if (select home_name from r where check_number = '1003') <> '#1 Home A' then raise exception 'FAIL 1003 home'; end if;

  select count(*) into v_n from r where check_number in ('1004','2004') and status = 'shares_deposit';
  if v_n <> 2 then raise exception 'FAIL case 4 shares_deposit %', v_n; end if;

  select count(*), max(amount), max(status), max(resident_names) into v_n, v_amt, v_status, v
    from r where check_number = '1005';
  if v_n <> 1 or v_amt <> 550 or v_status <> 'amount_match' then raise exception 'FAIL case 5 % % %', v_n, v_amt, v_status; end if;
  if (select resident_names from r where check_number = '1005') <> 'A One + B Two' then raise exception 'FAIL case 5 names'; end if;
  if (select payment_count from r where check_number = '1005') <> 2 then raise exception 'FAIL case 5 count'; end if;

  select count(*), max(amount) into v_n, v_amt from r where check_number = '7001';
  if v_n <> 1 or v_amt <> 60 then raise exception 'FAIL case 6 mistyped merged: % %', v_n, v_amt; end if;

  if (select status from r where check_number = '1007') <> 'other_company' then raise exception 'FAIL case 7'; end if;
  if (select bank_llc_id from r where check_number = '1007') <> 'LLC-B' then raise exception 'FAIL case 7 llc'; end if;

  select count(*) into v_n from r where check_number in ('1008','2008') and status = 'deposited_with_others'
     and bank_transaction_id = 'b0000000-0000-0000-0000-000000000008';
  if v_n <> 2 then raise exception 'FAIL case 8 %', v_n; end if;

  if (select status from r where check_number = '01-000000045828') <> 'electronic' then raise exception 'FAIL case 9'; end if;
  select count(*) into v_n from r where check_number = '1010' and status = 'possible_double';
  if v_n <> 2 then raise exception 'FAIL case 10 %', v_n; end if;
  if (select status from r where check_number = '1011') <> 'too_recent' then raise exception 'FAIL case 11'; end if;
  if (select bank_data_through from r where check_number = '1011') <> '2026-12-20' then raise exception 'FAIL case 11 feed'; end if;
  if (select status from r where check_number = '1012') <> 'not_found' then raise exception 'FAIL case 12'; end if;
  if (select status from r where check_number = '2016') <> 'shares_deposit' then raise exception 'FAIL case 16'; end if;
  select count(*) into v_n from r where reason is null or reason = '';
  if v_n <> 0 then raise exception 'FAIL reason missing'; end if;
  -- review fixes
  select count(*), max(amount), max(status), max(pni_amount) into v_n, v_amt, v_status, v
    from r where check_number = '1017';
  if v_n <> 1 or v_amt <> 1050 or v_status <> 'amount_match' or v::numeric <> 50 then raise exception 'FAIL case 17 % % % %', v_n, v_amt, v_status, v; end if;
  if exists (select 1 from r where check_number = '1018') then raise exception 'FAIL case 18 bpm-tied listed'; end if;
  if (select status from r where check_number = '2018') <> 'not_found' then raise exception 'FAIL case 18 deposit offered'; end if;
  if (select status from r where check_number = '1019') <> 'not_found' then raise exception 'FAIL case 19'; end if;
  if (select status from r where check_number = '1020') <> 'not_found' then raise exception 'FAIL case 20 %', (select status from r where check_number = '1020'); end if;
  select count(*) into v_n from r where check_number in ('1021','2021','3021','4021') and status = 'deposited_with_others';
  if v_n <> 2 then raise exception 'FAIL case 21 %', v_n; end if;
  if (select count(*) from r where check_number = '5001') <> 1 then raise exception 'FAIL case 22 untied duplicate hidden'; end if;
  if coalesce((select status from r where check_number = '1023'),'none') <> 'amount_match' then raise exception 'FAIL case 23 %', (select status from r where check_number = '1023'); end if;
  if coalesce((select status from r where check_number = '1024'),'none') <> 'near_amount' then raise exception 'FAIL case 24 %', (select status from r where check_number = '1024'); end if;
  raise notice 'PASS rules (% rows)', (select count(*) from r);
end $$;

-- company filter
do $$ begin
  if (select count(*) from public.checks_not_in_bank_report('2026-10-01','2026-12-30','LLC-B')) <> 1 then raise exception 'FAIL llc filter'; end if;
  if exists (select 1 from public.checks_not_in_bank_report('2026-10-01','2026-12-30',null) where status = 'amount_match') then raise exception 'FAIL matches returned by default'; end if;
  if exists (select 1 from public.checks_not_in_bank_report('2026-10-01','2026-12-30','LLC-B') where llc_id <> 'LLC-B') then raise exception 'FAIL llc filter rows'; end if;
  raise notice 'PASS company filter';
end $$;

-- bad ranges
do $$ begin
  begin perform public.checks_not_in_bank_report('2026-12-30','2026-10-01',null); raise exception 'FAIL from>to accepted';
  exception when sqlstate '22023' then null; end;
  begin perform public.checks_not_in_bank_report('2025-01-01','2026-12-30',null); raise exception 'FAIL 400-day cap';
  exception when sqlstate '22023' then null; end;
  raise notice 'PASS ranges';
end $$;

-- defaults (last 90 days to today) run without error
select count(*) >= 0 as defaults_ok from public.checks_not_in_bank_report();

-- gate: a non-bank seat is refused
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$ begin
  begin perform public.checks_not_in_bank_report('2026-10-01','2026-12-30',null); raise exception 'FAIL gate let a caregiver in';
  exception when sqlstate '42501' then null; end;
  raise notice 'PASS gate (signed-in non-bank seat)';
end $$;
reset role;

-- anon / PUBLIC have no EXECUTE; it is SECURITY INVOKER, STABLE, pg_temp last
do $$ begin
  if has_function_privilege('anon', 'public.checks_not_in_bank_report(date,date,text,boolean)', 'execute') then raise exception 'FAIL anon can execute'; end if;
  if not has_function_privilege('authenticated', 'public.checks_not_in_bank_report(date,date,text,boolean)', 'execute') then raise exception 'FAIL authenticated cannot execute'; end if;
  if (select prosecdef from pg_proc where proname = 'checks_not_in_bank_report') then raise exception 'FAIL definer'; end if;
  if (select provolatile from pg_proc where proname = 'checks_not_in_bank_report') <> 's' then raise exception 'FAIL not stable'; end if;
  if not (select array_to_string(proconfig, ',') like '%search_path=public, pg_temp%' from pg_proc where proname = 'checks_not_in_bank_report')
    then raise exception 'FAIL search_path'; end if;
  raise notice 'PASS grants';
end $$;

-- nothing written
do $$ begin
  if (select row(p, b, ph, bh) from counts_before) is distinct from
     (select row((select count(*) from accounting_payment), (select count(*) from bank_transaction),
                 (select md5(string_agg(t::text, '|' order by t.id)) from accounting_payment t),
                 (select md5(string_agg(t::text, '|' order by t.id)) from bank_transaction t)))
  then raise exception 'FAIL data changed'; end if;
  raise notice 'PASS nothing written';
end $$;
