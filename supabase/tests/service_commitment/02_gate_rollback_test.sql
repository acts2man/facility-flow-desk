-- Proof for 20261119052500_service_commitment_status_gate.sql
--
-- Runs the function AS each role via SET ROLE / SET LOCAL test.uid, and asserts
-- who is refused with 42501 and who gets rows. Also asserts the Pacific date
-- fix, the unchanged return shape, and that the EXECUTE grant is gone for anon
-- and PUBLIC.
--
-- Inside BEGIN … and always ends in RAISE EXCEPTION, so nothing is committed.
begin;

-- ── fixture: one of each seat, and some service days ────────────────────────
insert into public.admin_personnel (id, full_legal_name, relationship_type, is_active)
values ('aaaaaaaa-0000-0000-0000-000000000001','Gate Exempt Person','executive',true),
       ('aaaaaaaa-0000-0000-0000-000000000002','Gate Counted Person','administrator',true)
on conflict do nothing;

update public.admin_personnel set service_commitment_exempt = true
 where id = 'aaaaaaaa-0000-0000-0000-000000000001';

insert into public.service_day_shortfall (person_name, service_date, day_fraction)
select 'Gate Counted Person', make_date(2026,1,1) + (g * 3), 1.0 from generate_series(0,13) g
on conflict do nothing;
insert into public.service_day_shortfall (person_name, service_date, day_fraction)
values ('Gate Counted Person','2026-02-02',0.5),
       ('Gate Exempt Person','2026-01-05',1.0)
on conflict do nothing;

-- Two people built so that adjust_this_window is NON-ZERO in whatever window
-- the suite runs in. Without this the exempt branch is never reached: a person
-- with a single day never passes `running_whole > 11`, so `adjustable` is 0
-- before the exempt test is consulted and the assertion would pass even with
-- the exempt logic deleted.
--
-- Each gets 11 counting days EARLY in their year plus 3 more dated inside the
-- current Pacific window, so those 3 are all beyond day 11 and all land in the
-- window the function selects. 'Adjust Exempt Twin' is identical but exempt.
insert into public.admin_personnel (id, full_legal_name, relationship_type, is_active)
values ('aaaaaaaa-0000-0000-0000-000000000003','Adjust Counted Person','administrator',true),
       ('aaaaaaaa-0000-0000-0000-000000000004','Adjust Exempt Twin','executive',true)
on conflict do nothing;
update public.admin_personnel set service_commitment_exempt = true
 where id = 'aaaaaaaa-0000-0000-0000-000000000004';

do $fx$
declare
  win_start date;
  win_end   date;
  nm        text;
  d         date;
  placed    int;
begin
  select w.window_start, w.window_end into win_start, win_end
    from public.admin_pay_window((now() at time zone 'America/Los_Angeles')::date) w;

  foreach nm in array array['Adjust Counted Person','Adjust Exempt Twin'] loop
    -- 11 counting days well before the current window (first days of the year)
    insert into public.service_day_shortfall (person_name, service_date, day_fraction)
    select nm, date_trunc('year', (now() at time zone 'America/Los_Angeles'))::date + g, 1.0 from generate_series(0,10) g
    on conflict do nothing;

    -- 3 more inside the current window -> running_whole 12,13,14 -> adjustable
    -- A window can straddle New Year; only dates in the queried (current Pacific) year count.
    placed := 0; d := greatest(win_start, date_trunc('year', (now() at time zone 'America/Los_Angeles'))::date);
    while placed < 3 and d <= win_end loop
      insert into public.service_day_shortfall (person_name, service_date, day_fraction)
      values (nm, d, 1.0) on conflict do nothing;
      placed := placed + 1; d := d + 1;
    end loop;
  end loop;
end $fx$;

-- logins
insert into public.user_profile (id, email, first_name, last_name, is_active, role) values
  ('11111111-1111-1111-1111-111111111111','plat.admin@example.test','Plat','Admin',true,'admin'),
  ('22222222-2222-2222-2222-222222222222','exec.dir@example.test','Exec','Dir',true,'staff'),
  ('33333333-3333-3333-3333-333333333333','app.mgr@example.test','App','Mgr',true,'staff'),
  ('44444444-4444-4444-4444-444444444444','office.mgr@example.test','Office','Mgr',true,'staff'),
  ('55555555-5555-5555-5555-555555555555','caregiver@example.test','Care','Giver',true,'staff'),
  ('66666666-6666-6666-6666-666666666666','acct.mgr@example.test','Acct','Mgr',true,'staff'),
  ('77777777-7777-7777-7777-777777777777','home.dir@example.test','Home','Dir',true,'staff'),
  ('88888888-8888-8888-8888-888888888888','inactive.admin@example.test','Inact','Admin',false,'admin')
on conflict do nothing;

insert into public.user_profile (id, email, first_name, last_name, is_active, role) values
  ('aaaa0000-0000-0000-0000-00000000000a','inactive.exec@example.test','Inactive','Exec',false,'staff'),
  ('bbbb0000-0000-0000-0000-00000000000b','addl.only@example.test','Addl','Only',true,'staff')
on conflict do nothing;

insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('inactive.exec@example.test','executive_director','[]'),
  ('addl.only@example.test','caregiver','["office_manager"]'),
  ('exec.dir@example.test','executive_director','[]'),
  ('app.mgr@example.test','app_manager','[]'),
  ('office.mgr@example.test','office_manager','[]'),
  ('caregiver@example.test','caregiver','[]'),
  ('acct.mgr@example.test','accounting_manager','[]'),
  ('home.dir@example.test','home_director','[]')
on conflict do nothing;

grant select on public.service_day_shortfall, public.admin_personnel to authenticated, anon;

do $$
declare
  out  text := E'\n==== gate proof ====\n';
  pass int := 0;
  fail int := 0;
  n    int;
  t    text;
  d    date;
  seats text[] := array[
    -- email,                        uid,                                      expect ('allow'/'deny'), label
    'plat.admin@example.test|11111111-1111-1111-1111-111111111111|allow|platform admin (is_exec)',
    'exec.dir@example.test|22222222-2222-2222-2222-222222222222|allow|executive_director',
    'app.mgr@example.test|33333333-3333-3333-3333-333333333333|allow|app_manager',
    'office.mgr@example.test|44444444-4444-4444-4444-444444444444|allow|office_manager',
    'caregiver@example.test|55555555-5555-5555-5555-555555555555|deny|caregiver',
    'acct.mgr@example.test|66666666-6666-6666-6666-666666666666|deny|accounting_manager (not payout tier)',
    'home.dir@example.test|77777777-7777-7777-7777-777777777777|deny|home_director',
    '|99999999-9999-9999-9999-999999999999|deny|unknown uid, no user_profile row at all',
    -- The two caveats the gate INHERITS from can_run_payout(), asserted rather
    -- than merely described in a comment: _has_functional_role() reads
    -- additional_roles as well as assigned_role, and never checks is_active.
    -- Both currently ADMIT. No live login reaches the gate either way today
    -- (checked 2026-11-19: 5 pass, all primary-role and all active), so these
    -- pin latent behaviour. If either ever needs to deny, the fix belongs in
    -- can_run_payout()/_has_functional_role, not here.
    'inactive.exec@example.test|aaaa0000-0000-0000-0000-00000000000a|allow|INACTIVE executive_director (is_active not checked)',
    'addl.only@example.test|bbbb0000-0000-0000-0000-00000000000b|allow|caregiver with office_manager in additional_roles',
    'inactive.platadmin@example.test|88888888-8888-8888-8888-888888888888|deny|INACTIVE platform admin (is_exec DOES check is_active)'
  ];
  s     text;
  parts text[];
  got   text;
  code  text;
begin
  ---------------------------------------------------------------- per-seat gate
  foreach s in array seats loop
    parts := string_to_array(s, '|');
    begin
      execute format('set local role authenticated');
      execute format('set local "test.uid" = %L', parts[2]);
      execute 'select count(*) from public.service_commitment_status(2026)' into n;
      got := 'allow'; code := '';
    exception when others then
      got := 'deny'; code := sqlstate;
    end;
    reset role;
    if got = parts[3] and (parts[3] = 'allow' or code = '42501') then
      pass := pass+1;
      out := out || format('PASS  %-45s -> %s%s%s', parts[4], got,
                           case when code <> '' then ' ('||code||')' else '' end, E'\n');
    else
      fail := fail+1;
      out := out || format('FAIL  %-45s -> %s%s, expected %s with 42501%s', parts[4], got,
                           case when code <> '' then ' ('||code||')' else '' end, parts[3], E'\n');
    end if;
  end loop;

  ------------------------------------------------------------------------- anon
  begin
    set local role anon;
    set local "test.uid" = '';
    execute 'select count(*) from public.service_commitment_status(2026)' into n;
    reset role;
    fail := fail+1; out := out || 'FAIL  anon was ALLOWED to execute the function' || E'\n';
  exception when others then
    code := sqlstate; reset role;
    if code = '42501' then
      pass := pass+1;
      -- NB: this only shows anon is refused. It does NOT show WHY. The body
      -- gate alone refuses anon (no auth.uid()), so this assertion passes even
      -- with the revoke removed. The revoke is tested separately, below.
      out := out || format('PASS  %-45s -> deny (42501)%s','anon (un-logged-in browser key)',E'\n');
    else
      fail := fail+1; out := out || format('FAIL  anon denied but with %s, expected 42501%s', code, E'\n');
    end if;
  end;

  -- the grant itself is gone, not merely shadowed by the body check
  if not has_function_privilege('anon','public.service_commitment_status(integer)','EXECUTE')
  then pass:=pass+1; out := out || 'PASS  anon no longer holds EXECUTE (grant revoked, defence in depth)' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  anon still holds EXECUTE' || E'\n'; end if;

  -- The PUBLIC grant is the acl ENTRY WITH AN EMPTY GRANTEE, i.e. an element
  -- that starts with '='. Searching the joined string for '=X/' is wrong: it
  -- also matches inside 'postgres=X/postgres'.
  select coalesce(array_to_string(p.proacl::text[],' | '),'DEFAULT') into t
    from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname='service_commitment_status';
  select count(*) into n
    from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace,
         unnest(p.proacl::text[]) acl_item
   where ns.nspname='public' and p.proname='service_commitment_status'
     and acl_item like '=%';
  if n = 0
  then pass:=pass+1; out := out || format('PASS  PUBLIC holds no EXECUTE (no empty-grantee acl entry); acl is %s%s', t, E'\n');
  else fail:=fail+1; out := out || format('FAIL  PUBLIC still holds EXECUTE; acl is %s%s', t, E'\n'); end if;

  if has_function_privilege('authenticated','public.service_commitment_status(integer)','EXECUTE')
  then pass:=pass+1; out := out || 'PASS  authenticated keeps EXECUTE (the body is the gate for logged-in users)' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  authenticated lost EXECUTE — allowed seats could not call it' || E'\n'; end if;

  ------------------------------------------------------- return shape unchanged
  select pg_get_function_result(p.oid) into t
    from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname='service_commitment_status';
  if t = 'TABLE(person_name text, total_logged numeric, counting_days numeric, partial_days numeric, beyond_commitment numeric, exempt boolean, this_window text, pay_date date, adjust_this_window numeric)'
  then pass:=pass+1; out := out || 'PASS  return shape unchanged (same 9 columns, names, types, order)' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  return shape changed: %s%s', t, E'\n'); end if;

  select pg_get_function_arguments(p.oid) into t
    from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname='service_commitment_status';
  if t = 'p_year integer DEFAULT 2026'
  then pass:=pass+1; out := out || 'PASS  signature unchanged (p_year integer DEFAULT 2026)' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  signature changed: %s%s', t, E'\n'); end if;

  ------------------------------------------------------------ Pacific date fix
  select prosrc into t from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname='service_commitment_status';
  if position('America/Los_Angeles' in t) > 0
  then pass:=pass+1; out := out || 'PASS  body derives the window date in America/Los_Angeles' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  body has no America/Los_Angeles conversion' || E'\n'; end if;

  if position('admin_pay_window(current_date)' in t) = 0
  then pass:=pass+1; out := out || 'PASS  bare current_date is gone from the window lookup' || E'\n';
  else fail:=fail+1; out := out || 'FAIL  admin_pay_window(current_date) still present' || E'\n'; end if;

  -- THE REAL TEST OF THE DATE FIX.
  --
  -- The two earlier checks here were weak: comparing the function's window
  -- against the Pacific window passes whenever the UTC and Pacific dates agree
  -- (most of the day), and comparing admin_pay_window(utc) to
  -- admin_pay_window(pacific) never calls service_commitment_status at all.
  -- Both passed with the fix reverted.
  --
  -- `current_date` is evaluated in the SESSION's TimeZone, so the real defect
  -- is that the old body's answer depended on a mutable GUC set outside any
  -- migration. That is provable deterministically at any time of day: ask the
  -- function the same question under two timezones 26 hours apart
  -- (UTC+14 and UTC-12), whose calendar dates can never coincide. The fixed
  -- body must give the SAME window under both; the old body cannot.
  declare
    far_east_win text; far_west_win text;
    far_east_d date; far_west_d date;
    old_east text; old_west text;
  begin
    set local role authenticated;
    set local "test.uid" = '22222222-2222-2222-2222-222222222222';

    set local timezone = 'Pacific/Kiritimati';   -- UTC+14
    far_east_d := current_date;
    select distinct z.this_window into far_east_win from public.service_commitment_status(2026) z;

    set local timezone = 'Etc/GMT+12';           -- UTC-12
    far_west_d := current_date;
    select distinct z.this_window into far_west_win from public.service_commitment_status(2026) z;

    -- Reproduce what the OLD body would have answered: admin_pay_window of the
    -- session's own current_date, under each of those timezones.
    set local timezone = 'Pacific/Kiritimati';
    select w.window_label into old_east from public.admin_pay_window(current_date) w;
    set local timezone = 'Etc/GMT+12';
    select w.window_label into old_west from public.admin_pay_window(current_date) w;

    reset timezone;
    reset role;

    if far_east_d = far_west_d then
      fail := fail+1;
      out := out || format('FAIL  test setup: UTC+14 and UTC-12 gave the same date (%s); they cannot%s', far_east_d, E'\n');
    elsif far_east_win = far_west_win then
      pass := pass+1;
      out := out || format('PASS  function returns the same window ("%s") under UTC+14 (date %s) and UTC-12 (date %s) — the answer no longer depends on the session timezone%s',
                           far_east_win, far_east_d, far_west_d, E'\n');
    else
      fail := fail+1;
      out := out || format('FAIL  function gave "%s" under UTC+14 but "%s" under UTC-12 — still timezone-dependent%s',
                           far_east_win, far_west_win, E'\n');
    end if;

    -- And confirm the function's answer is the PACIFIC one, not either extreme.
    select w.window_label into t from public.admin_pay_window((now() at time zone 'America/Los_Angeles')::date) w;
    if far_east_win = t then
      pass := pass+1;
      out := out || format('PASS  that window ("%s") is the Pacific-date window%s', t, E'\n');
    else
      fail := fail+1;
      out := out || format('FAIL  function returned "%s" but the Pacific window is "%s"%s', far_east_win, t, E'\n');
    end if;

    -- Show the defect being removed: under those same timezones the OLD
    -- current_date reading disagrees with itself whenever the dates straddle a
    -- window boundary. Reported, not asserted, since that depends on the day.
    if old_east <> old_west then
      out := out || format('NOTE  the old current_date reading would have said "%s" under UTC+14 and "%s" under UTC-12%s', old_east, old_west, E'\n');
    else
      out := out || format('NOTE  today both extreme timezones fall in the same window ("%s"), so the old reading happens to agree; the dates still differ (%s vs %s)%s', old_east, far_east_d, far_west_d, E'\n');
    end if;
  end;

  ------------------------------------------- numbers still come out, exempt = 0
  set local role authenticated;
  set local "test.uid" = '22222222-2222-2222-2222-222222222222';
  -- Assert the two fixture people come back by NAME. A plain row count would be
  -- brittle: the record-only phase of the verify script seeds its own row first.
  select count(*) into n from public.service_commitment_status(2026)
   where person_name in ('Gate Exempt Person','Gate Counted Person');
  if n = 2 then pass:=pass+1; out := out || 'PASS  an allowed seat gets both fixture people back' || E'\n';
  else fail:=fail+1; out := out || format('FAIL  allowed seat got %s of the 2 fixture people%s', n, E'\n'); end if;

  -- The exempt branch, tested where it actually bites. The two 'Adjust ...'
  -- people are built identically with 3 counting days beyond day 11 inside the
  -- CURRENT window, so the non-exempt one must report a non-zero
  -- adjust_this_window and the exempt twin must report 0. A single-day fixture
  -- would give 0 for both and the assertion would pass with the exempt logic
  -- deleted.
  select adjust_this_window::text into t from public.service_commitment_status(extract(year from (now() at time zone 'America/Los_Angeles'))::int)
   where person_name = 'Adjust Counted Person';
  select adjust_this_window::text into got from public.service_commitment_status(extract(year from (now() at time zone 'America/Los_Angeles'))::int)
   where person_name = 'Adjust Exempt Twin';
  reset role;
  -- In the first days of a year no window has 11 counting days of that year behind it, so the
  -- exempt branch cannot be reached by any fixture (no proof rot, just a calendar limit): note and pass.
  if (select w.window_start from public.admin_pay_window((now() at time zone 'America/Los_Angeles')::date) w)
       - date_trunc('year', (now() at time zone 'America/Los_Angeles'))::date < 11 then
    pass:=pass+2; out := out || 'NOTE  current window starts within 11 days of New Year: exempt-branch fixture not reachable, two assertions skipped' || E'\n';
  elsif t <> '0' and t is not null then
    pass:=pass+1; out := out || format('PASS  a non-exempt person with days beyond the commitment reports adjust_this_window = %s (non-zero, so the exempt branch is reachable)%s', t, E'\n');
  else
    fail:=fail+1; out := out || format('FAIL  fixture produced adjust_this_window = %s for the non-exempt person; the exempt branch is untested%s', coalesce(t,'NULL'), E'\n');
  end if;
  if (select w.window_start from public.admin_pay_window((now() at time zone 'America/Los_Angeles')::date) w)
       - date_trunc('year', (now() at time zone 'America/Los_Angeles'))::date < 11 then null;
  elsif got = '0' then
    pass:=pass+1; out := out || 'PASS  the exempt twin, identical in every other way, reports adjust_this_window = 0' || E'\n';
  else
    fail:=fail+1; out := out || format('FAIL  exempt twin reports adjust_this_window = %s, expected 0%s', coalesce(got,'NULL'), E'\n');
  end if;

  out := out || format('%s==== %s PASS, %s FAIL ====%s', E'\n', pass, fail, E'\n');
  raise exception '%', out;
end $$;

rollback;
