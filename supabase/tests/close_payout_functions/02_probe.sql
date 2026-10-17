-- Probe for 20261012133157_close_open_payout_functions: every function under
-- test, called as one login, reduced to {rows, md5} or {err: SQLSTATE}.
-- generate_disbursement_batch is called with p_dry_run => true ONLY, and the
-- two alert checks with p_dry_run => true. Same probe before and after.

\set ON_ERROR_STOP on

create table public.cpf_logins (role text primary key, uid uuid, tier boolean);
insert into cpf_logins values
  ('caregiver',                     '0591e9bb-18d4-41e9-857d-5457b8c0260f', false),
  ('accounting_manager',            '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', false),
  ('home_director',                 '56e8c703-491b-4d22-98b5-cb982d92dd1a', false),
  ('resident_services_coordinator', '9e7213a0-728c-446f-bcc6-9d6c06170b7d', false),
  ('no_user',                       null,                                   false),
  ('office_manager',                '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', true),
  ('app_manager',                   '41e48971-5109-4b7f-b81c-02177f6cf06a', true),
  ('executive_director',            '1648296e-5654-48ce-b713-6ebe983aa84a', true);
create table public.cpf_result (phase text, role text, fn text, r jsonb, primary key (phase, role, fn));
grant select on cpf_logins to authenticated, anon;
grant insert, select on cpf_result to authenticated, anon;

-- One call, reduced. A set is md5'd in a fixed order; a scalar is md5'd as is.
create or replace function public.cpf_one(p_fn text) returns jsonb
language plpgsql as $$
declare n bigint; h text;
begin
  case p_fn
  when 'get_staff_payout_entries' then
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), '')) into n, h
      from public.get_staff_payout_entries('5aaaaaaa-0000-4000-8000-000000000001') t;
  when 'get_staff_payment_history' then
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), '')) into n, h
      from public.get_staff_payment_history('5aaaaaaa-0000-4000-8000-000000000001') t;
  when 'payout_adjustment_lines' then
    select jsonb_array_length(j), md5(j::text) into n, h from (select public.payout_adjustment_lines(
      'ba000000-0000-4000-8000-000000000001','5aaaaaaa-0000-4000-8000-000000000001','LLC-0001') j) x;
  when 'payout_adjustment_lines_by_ids' then
    select jsonb_array_length(j), md5(j::text) into n, h from (select public.payout_adjustment_lines_by_ids(
      array['ad000000-0000-4000-8000-000000000001'::uuid]) j) x;
  when 'payout_rate_at_home' then
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), '')) into n, h
      from public.payout_rate_at_home() t;
  when 'get_payout_runs' then
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), '')) into n, h
      from public.get_payout_runs('2026-10-03','2026-10-16') t;
  when 'check_ach_enrollment_gaps' then
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), '')) into n, h
      from public.check_ach_enrollment_gaps(true) t;
  when 'check_unbacked_paid_timecards' then
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t::text), '')) into n, h
      from public.check_unbacked_paid_timecards(true, false) t;
  when 'generate_disbursement_batch' then
    select (j->>'entry_count')::bigint, md5(j::text) into n, h
      from (select public.generate_disbursement_batch('2026-10-03','2026-10-16', null, false, true) j) x;
  end case;
  return jsonb_build_object('rows', n, 'md5', h);
exception when others then
  return jsonb_build_object('err', sqlstate);
end $$;
grant execute on function public.cpf_one(text) to authenticated, anon;

create or replace function public.cpf_fns() returns setof text language sql immutable as $$
  select unnest(array['get_staff_payout_entries','get_staff_payment_history',
    'payout_adjustment_lines','payout_adjustment_lines_by_ids','payout_rate_at_home',
    'get_payout_runs','check_ach_enrollment_gaps','check_unbacked_paid_timecards',
    'generate_disbursement_batch']) $$;
grant execute on function public.cpf_fns() to authenticated, anon;

-- Every login (as `authenticated`, JWT claims set like PostgREST), then anon.
create or replace function public.cpf_run(p_phase text) returns void
language plpgsql as $$
declare l record; f text;
begin
  for l in select * from cpf_logins loop
    perform set_config('request.jwt.claims',
      case when l.uid is null then json_build_object('role','authenticated')::text
           else json_build_object('sub', l.uid, 'role', 'authenticated')::text end, true);
    for f in select * from cpf_fns() loop
      insert into cpf_result values (p_phase, l.role, f, cpf_one(f));
    end loop;
  end loop;
end $$;
grant execute on function public.cpf_run(text) to authenticated;

create or replace function public.cpf_run_anon(p_phase text) returns void
language plpgsql as $$
declare f text;
begin
  perform set_config('request.jwt.claims', json_build_object('role','anon')::text, true);
  for f in select * from cpf_fns() loop
    insert into cpf_result values (p_phase, 'anon', f, cpf_one(f));
  end loop;
end $$;
grant execute on function public.cpf_run_anon(text) to anon;

-- Function shape, to prove the migration changes nothing but the body + ACL.
create table public.cpf_shape (phase text, sig text, secdef boolean, vol "char", cfg text[],
  rettype text, args text, primary key (phase, sig));
create or replace function public.cpf_snap(p_phase text) returns void language sql as $$
  insert into cpf_shape
  select p_phase, p.oid::regprocedure::text, p.prosecdef, p.provolatile, p.proconfig,
         pg_get_function_result(p.oid), pg_get_function_arguments(p.oid)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in (select * from cpf_fns()) $$;
