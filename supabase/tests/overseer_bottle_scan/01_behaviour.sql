-- Overseer bottle scan + the two AI off switches. Throwaway cluster only. Same seats as overseer_medication_entry:
-- overseerA = home f1 (resident a1), overseerB = home f2 (a2), cov covers overseerB today, covold's cover ended yesterday.
insert into public.user_profile (id, email, role, is_active) values
  ('00000000-0000-0000-0000-00000000c001', 'cov@t.test', 'user', true), ('00000000-0000-0000-0000-00000000c002', 'covold@t.test', 'user', true) on conflict do nothing;
insert into public.functional_assignment (user_email, assigned_role)
  select e, 'home_overseer' from unnest(array['cov@t.test', 'covold@t.test']) e where not exists (select 1 from public.functional_assignment where user_email = e);
delete from public.overseer_cover;
insert into public.overseer_cover (covering_user_id, covered_user_id, starts_on, ends_on) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e008', public.overseer__today() - 2, public.overseer__today() + 2),
  ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000e008', public.overseer__today() - 5, public.overseer__today() - 1);
delete from public.med_bottle_read;
update public.overseer_rule set value = 'false'::jsonb where key in ('bottle_scan_enabled', 'med_list_read_enabled');
create temp table r (n serial, ok boolean, what text);
create function pg_temp.ck(b boolean, w text) returns void language sql as $$ insert into r (ok, what) values (coalesce(b, false), w) $$;
-- 'ok', the refusal reason, or the SQLSTATE, called as that login.
create function pg_temp.go(who text, q text) returns text language plpgsql as $$
declare v jsonb; o text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', coalesce(who, ''), true);
  set local role authenticated;
  begin execute q into v; o := case when (v ->> 'ok')::boolean then 'ok' else v ->> 'reason' end;
  exception when others then o := sqlstate; end;
  reset role;
  return o;
end $$;
do $$
declare
  a text := '00000000-0000-0000-0000-00000000e007'; cov text := '00000000-0000-0000-0000-00000000c001'; old_ text := '00000000-0000-0000-0000-00000000c002';
  ex text := '00000000-0000-0000-0000-00000000e001'; cg text := '00000000-0000-0000-0000-00000000e011'; off_ text := '00000000-0000-0000-0000-00000000e026';
  pl text := '00000000-0000-0000-0000-00000000e014';
  s1 text := 'select public.med_bottle_read_start(''00000000-0000-0000-0000-0000000000a1'')';
  s2 text := 'select public.med_bottle_read_start(''00000000-0000-0000-0000-0000000000a2'')';
  l1 text := 'select public.med_list_read_start(''00000000-0000-0000-0000-0000000000a1'', ''x'')';
  n int;
begin
  perform pg_temp.ck(pg_temp.go(ex, s1) = 'switched_off', 'switch off: an executive is refused');
  perform pg_temp.ck(pg_temp.go(a, s1) = 'switched_off', 'NEW switch off: the overseer is refused in her own home');
  perform pg_temp.ck((select count(*) from public.med_bottle_read) = 0, 'switch off: no read was started');
  perform pg_temp.ck(pg_temp.go(ex, l1) = 'switched_off', 'NEW list upload switch off: an executive is refused');
  perform pg_temp.ck(pg_temp.go(a, l1) = '42501', 'the overseer cannot upload a medication list');
  perform pg_temp.ck(pg_temp.go(a, 'update public.overseer_rule set value = ''true''::jsonb where key = ''bottle_scan_enabled'' returning to_jsonb(key)') = '42501', 'the overseer cannot turn the scan on');
  update public.overseer_rule set value = 'true'::jsonb where key = 'bottle_scan_enabled';
  perform pg_temp.ck(pg_temp.go(ex, s1) = 'ok', 'scan on: an executive may scan');
  perform pg_temp.ck(pg_temp.go(a, s1) = 'ok', 'NEW scan on: the overseer may scan in her own home');
  perform pg_temp.ck(pg_temp.go(a, s2) = '42501', 'scan on: not in a home that is not hers');
  perform pg_temp.ck(pg_temp.go(cov, s2) = 'ok', 'NEW scan on: the covering overseer may scan in the covered home');
  perform pg_temp.ck(pg_temp.go(cov, s1) = '42501', 'scan on: the covering overseer not elsewhere');
  perform pg_temp.ck(pg_temp.go(old_, s2) = '42501', 'scan on: a cover that ended gives nothing');
  perform pg_temp.ck(pg_temp.go(off_, s1) = '42501', 'scan on: a switched-off overseer login is refused');
  perform pg_temp.ck(pg_temp.go(pl, s1) = '42501', 'scan on: a placement agent is refused');
  perform pg_temp.ck(pg_temp.go(cg, s1) = '42501', 'scan on: a caregiver is refused');
  perform pg_temp.ck(pg_temp.go(null, s1) = '42501', 'scan on: signed out is refused');
  perform pg_temp.ck(pg_temp.go(ex, l1) = 'switched_off', 'NEW turning the scan on does not turn the list upload on');
  for n in 2..40 loop perform pg_temp.go(a, s1); end loop;
  update public.med_bottle_read set resident_id = '00000000-0000-0000-0000-0000000000a2' where requested_by = a::uuid;
  insert into public.med_bottle_read (resident_id, requested_by) select '00000000-0000-0000-0000-0000000000a2', a::uuid from generate_series(1, 40);
  perform pg_temp.ck(pg_temp.go(a, s1) = 'rate_limited', 'NEW the hourly limit applies to the overseer');
end $$;
select case when ok then 'PASS' else 'FAIL' end || ' | ' || what from r order by n;
