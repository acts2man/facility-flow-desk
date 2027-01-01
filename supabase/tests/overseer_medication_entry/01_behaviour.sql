-- Overseer adds and edits medications (own + covered homes); never deletes, never logs a dose. Throwaway cluster only.
-- Seats and homes come from supabase/tests/medication_rbac/10_seats_and_data.sql: overseerA = home f1 (resident a1), overseerB = home f2 (a2).
-- Two extra overseers with no home of their own: cov (covers overseerB today) and covold (that cover ended yesterday).
insert into public.user_profile (id, email, role, is_active) values
  ('00000000-0000-0000-0000-00000000c001', 'cov@t.test', 'user', true), ('00000000-0000-0000-0000-00000000c002', 'covold@t.test', 'user', true) on conflict do nothing;
insert into public.functional_assignment (user_email, assigned_role)
  select e, 'home_overseer' from unnest(array['cov@t.test', 'covold@t.test']) e where not exists (select 1 from public.functional_assignment where user_email = e);
delete from public.overseer_cover;
insert into public.overseer_cover (covering_user_id, covered_user_id, starts_on, ends_on) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e008', public.overseer__today() - 2, public.overseer__today() + 2),
  ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000e008', public.overseer__today() - 5, public.overseer__today() - 1);
-- The audit is append-only; the throwaway copy is emptied between runs with its triggers off.
alter table public.medication_audit disable trigger user;
delete from public.medication_log; delete from public.medication;
insert into public.medication (id, resident_id, medication_name, dosage, status) values
  ('00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-0000000000a1', 'med one', '5 mg', 'active'),
  ('00000000-0000-0000-0000-00000000aa02', '00000000-0000-0000-0000-0000000000a2', 'med two', '5 mg', 'active');
insert into public.medication_log (id, medication_id, resident_id, status) values
  ('00000000-0000-0000-0000-00000000bb01', '00000000-0000-0000-0000-00000000aa01', '00000000-0000-0000-0000-0000000000a1', 'given');
delete from public.medication_audit;
alter table public.medication_audit enable trigger user;

create temp table r (n serial, ok boolean, what text);
grant all on r to public; grant usage on sequence r_n_seq to public;
-- Runs one statement as a login, in its own subtransaction. Returns rows touched, or -1 when refused with 42501.
create function pg_temp.go(who text, q text) returns int language plpgsql as $$
declare n int;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin execute q; get diagnostics n = row_count;
  exception when insufficient_privilege then n := -1; end;
  reset role;
  return n;
end $$;
create function pg_temp.ck(b boolean, w text) returns void language sql as $$ insert into r (ok, what) values (coalesce(b, false), w) $$;

do $$
declare
  a text := '00000000-0000-0000-0000-00000000e007'; cov text := '00000000-0000-0000-0000-00000000c001'; old_ text := '00000000-0000-0000-0000-00000000c002';
  ex text := '00000000-0000-0000-0000-00000000e001'; cg text := '00000000-0000-0000-0000-00000000e011'; off_ text := '00000000-0000-0000-0000-00000000e026';
  pl text := '00000000-0000-0000-0000-00000000e014';
  r1 text := '00000000-0000-0000-0000-0000000000a1'; r2 text := '00000000-0000-0000-0000-0000000000a2';
  m1 text := '00000000-0000-0000-0000-00000000aa01'; m2 text := '00000000-0000-0000-0000-00000000aa02'; l1 text := '00000000-0000-0000-0000-00000000bb01';
  add_ text := 'insert into public.medication (resident_id, medication_name, status) values (%L, ''new med'', ''active'')';
  upd text := 'update public.medication set dosage = %L where id = %L';
  logi text := 'insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')';
  x record;
begin
  perform pg_temp.ck(pg_temp.go(a, format(add_, r1)) = 1, 'overseer adds a medication in her own home');
  perform pg_temp.ck(pg_temp.go(a, format(upd, '10 mg', m1)) = 1, 'overseer edits a medication in her own home');
  select * into x from public.medication_audit where action = 'update' and row_id = m1::uuid order by acted_at desc limit 1;
  perform pg_temp.ck(x.real_actor_id = a::uuid and x.old_row ->> 'dosage' = '5 mg' and x.new_row ->> 'dosage' = '10 mg', 'the edit keeps who did it, the old value and the new value');
  perform pg_temp.ck((select count(*) from public.medication_audit where action = 'insert' and table_name = 'medication' and real_actor_id = a::uuid) = 1, 'the add keeps who did it');
  perform pg_temp.ck(pg_temp.go(a, format(add_, r2)) = -1, 'overseer cannot add in a home that is not hers');
  perform pg_temp.ck(pg_temp.go(a, format(upd, 'bad', m2)) = 0, 'overseer cannot edit in a home that is not hers');
  perform pg_temp.ck(pg_temp.go(a, format('update public.medication set resident_id = %L where id = %L', r2, m1)) = -1, 'overseer cannot move a medication to a resident outside her homes');
  perform pg_temp.ck(pg_temp.go(a, format('delete from public.medication where id = %L', m1)) = -1, 'overseer cannot delete a medication');
  perform pg_temp.ck(pg_temp.go(cov, format(add_, r2)) = 1, 'covering overseer adds in the covered home');
  perform pg_temp.ck(pg_temp.go(cov, format(upd, '20 mg', m2)) = 1, 'covering overseer edits in the covered home');
  perform pg_temp.ck(pg_temp.go(cov, format(add_, r1)) = -1, 'covering overseer cannot add in a home she does not cover');
  perform pg_temp.ck(pg_temp.go(old_, format(add_, r2)) = -1, 'a cover that ended gives nothing: add');
  perform pg_temp.ck(pg_temp.go(old_, format(upd, 'bad', m2)) = 0, 'a cover that ended gives nothing: edit');
  perform pg_temp.ck(pg_temp.go(off_, format(add_, r1)) = -1, 'a switched-off overseer login cannot add');
  perform pg_temp.ck(pg_temp.go(pl, format(add_, r1)) = -1, 'a placement agent still cannot add');
  perform pg_temp.ck(pg_temp.go(a, format(logi, m1, r1)) = -1, 'LOCK overseer cannot log a dose in her own home');
  perform pg_temp.ck(pg_temp.go(cov, format(logi, m2, r2)) = -1, 'LOCK covering overseer cannot log a dose');
  perform pg_temp.ck(pg_temp.go(a, format('update public.medication_log set notes = ''x'' where id = %L', l1)) = 0, 'LOCK overseer cannot change a dose log');
  perform pg_temp.ck(pg_temp.go(a, format('select 1 from public.medication_log where id = %L', l1)) = 1, 'overseer can still read a dose log of her home');
  perform pg_temp.ck(pg_temp.go(ex, format(logi, m1, r1)) = 1, 'executive can still log');
  perform pg_temp.ck(pg_temp.go(ex, format('update public.medication_log set notes = ''x'' where id = %L', l1)) = 1, 'executive can still change a log');
  perform pg_temp.ck(pg_temp.go(cg, format(logi, m1, r1)) = 1, 'caregiver of the home keeps what she had');
end $$;
select case when ok then 'PASS' else 'FAIL' end || ' | ' || what from r order by n;
