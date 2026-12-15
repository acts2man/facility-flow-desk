-- Medication RBAC proof, part 4: assertions the matrix cannot show (exact error text, privileges, grants, triggers, the screen's home rules).
-- Run in S2 on the throwaway cluster. Every line starts PASS or FAIL; the proof script stops with an error if any line is FAIL.
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;

-- Runs ONE statement as the CURRENT role and returns 'ok n=<rows>' or '<SQLSTATE>|<message>'. Always undone.
create or replace function rbac_t.try_msg(p_sql text) returns text language plpgsql as $$
declare v text; n bigint;
begin
  begin
    execute p_sql; get diagnostics n = row_count; v := 'ok n=' || n;
    raise exception 'rollback this attempt' using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then null;
    when others then v := sqlstate || '|' || sqlerrm;
  end;
  return v;
end $$;

-- As a seat (claims + database role), then back to the owner.
create or replace function rbac_t.as_seat(p_label text, p_sql text) returns text language plpgsql as $$
declare s record; v text;
begin
  select * into s from rbac_t.seat where label = p_label;
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
  execute format('set local role %I', s.dbrole);
  v := rbac_t.try_msg(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create or replace function rbac_t.extra_checks() returns setof text language plpgsql as $$
declare
  r1 text := rbac_t.m('r1'); r2 text := rbac_t.m('r2'); m1 text := rbac_t.m('m1'); m3 text := rbac_t.m('m3'); m6 text := rbac_t.m('m6'); l1 text := rbac_t.m('l1');
  gate_msg constant text := 'Only an Executive Director, App Manager, Home Director, Team Lead, Resident Services Coordinator or Office Manager can delete a medication or an administration log. To stop a medication, set its status to Discontinued.';
  block_msg constant text := 'This medication has administration logs, so it cannot be deleted. Set its status to Discontinued to stop it.';
  v text; f1 uuid := rbac_t.m('f1')::uuid; f2 uuid := rbac_t.m('f2')::uuid; e text; pass int := 0; fail int := 0;
  ins_log constant text := 'insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')';
begin
  -- 1. the hard error for a login that may not delete, with the exact wording, on both tables, for each kind of non-edit seat
  foreach e in array array['caregiverA', 'homeadminA', 'overseerA', 'placement', 'nofunc', 'borrow_view', 'inactive', 'legacy'] loop
    v := rbac_t.as_seat(e, format('delete from public.medication where id = %L', m1));
    if v = '42501|' || gate_msg then pass := pass + 1; else fail := fail + 1; return next format('FAIL: %s deleting a medication got %s', e, left(v, 160)); end if;
    v := rbac_t.as_seat(e, format('delete from public.medication_log where id = %L', l1));
    if v = '42501|' || gate_msg then pass := pass + 1; else fail := fail + 1; return next format('FAIL: %s deleting a log got %s', e, left(v, 160)); end if;
  end loop;
  return next format('%s: the delete error (exact wording) for 8 non-edit seats x 2 tables', case when fail = 0 then 'PASS' else 'FAIL' end);
  -- a delete that matches NO row also gets the error (a statement-level trigger, not a row-level one)
  v := rbac_t.as_seat('caregiverA', $q$delete from public.medication where id = '00000000-0000-0000-0000-0000000000ff'$q$);
  return next case when v = '42501|' || gate_msg then 'PASS: a delete that matches no row still gets the error' else 'FAIL: zero-row delete got ' || left(v, 120) end;
  v := rbac_t.as_seat('nofunc', format('delete from public.medication where resident_id = %L', r1));
  return next case when v = '42501|' || gate_msg then 'PASS: a login that cannot even read the table gets the error, not 0 rows' else 'FAIL: no-access delete got ' || left(v, 120) end;

  -- 2. a medication with logs cannot be deleted, with the exact wording; one without can
  v := rbac_t.as_seat('exec', format('delete from public.medication where id = %L', m1));
  return next case when v = '23001|' || block_msg then 'PASS: an executive deleting a medication that has logs gets the block message (23001)' else 'FAIL: block got ' || left(v, 140) end;
  v := rbac_t.as_seat('exec', format('delete from public.medication where id = %L', m3));
  return next case when v = 'ok n=1' then 'PASS: an executive can delete a medication that has no logs' else 'FAIL: delete without logs got ' || left(v, 140) end;
  -- the owner and service_role are not stopped by either guard (same pattern as guard_*)
  v := rbac_t.try_msg(format('delete from public.medication where id = %L', m1));
  return next case when v = 'ok n=1' then 'PASS: the table owner can delete a medication that has logs' else 'FAIL: owner delete got ' || left(v, 140) end;
  set local role service_role;
  v := rbac_t.try_msg(format('delete from public.medication where id = %L', m1));
  reset role;
  return next case when v = 'ok n=1' then 'PASS: service_role can delete a medication that has logs' else 'FAIL: service_role delete got ' || left(v, 140) end;

  -- 3. TRUNCATE and other privileges
  foreach e in array array['exec', 'anon'] loop
    v := rbac_t.as_seat(e, 'truncate public.medication');
    return next case when v like '42501|%' then format('PASS: %s cannot TRUNCATE medication (%s)', e, left(v, 60)) else format('FAIL: %s TRUNCATE got %s', e, left(v, 120)) end;
    v := rbac_t.as_seat(e, 'truncate public.medication_log');
    return next case when v like '42501|%' then format('PASS: %s cannot TRUNCATE medication_log', e) else format('FAIL: %s TRUNCATE log got %s', e, left(v, 120)) end;
  end loop;
  return next case when (select bool_and(has_table_privilege('authenticated', t, pr)) from unnest(array['public.medication', 'public.medication_log']) t, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) pr)
                    and not has_table_privilege('authenticated', 'public.medication', 'TRUNCATE') and not has_table_privilege('authenticated', 'public.medication_log', 'TRUNCATE')
                    and not has_table_privilege('authenticated', 'public.medication', 'REFERENCES') and not has_table_privilege('authenticated', 'public.medication', 'TRIGGER')
                    and not has_table_privilege('authenticated', 'public.medication_log', 'REFERENCES') and not has_table_privilege('authenticated', 'public.medication_log', 'TRIGGER')
                    and not has_table_privilege('anon', 'public.medication', 'SELECT') and not has_table_privilege('anon', 'public.medication_log', 'SELECT')
                 then 'PASS: authenticated has SELECT/INSERT/UPDATE/DELETE and no TRUNCATE/REFERENCES/TRIGGER; anon has nothing' else 'FAIL: table privileges' end;

  -- 4. function grants: wrappers for signed-in logins only, internals for nobody, nothing for anon / PUBLIC
  return next case when (select bool_and(has_function_privilege('authenticated', p, 'EXECUTE') and has_function_privilege('service_role', p, 'EXECUTE')
                                         and not has_function_privilege('anon', p, 'EXECUTE') and not has_function_privilege('public', p, 'EXECUTE'))
                         from unnest(array['public.medication_access_level()', 'public.medication_can_log(uuid)', 'public.medication_can_manage(uuid)']) p)
                 then 'PASS: medication_access_level / _can_log / _can_manage: executable by authenticated and service_role, not by anon or PUBLIC'
                 else 'FAIL: wrapper grants' end;
  return next case when (select bool_and(not has_function_privilege('authenticated', p, 'EXECUTE') and not has_function_privilege('anon', p, 'EXECUTE') and not has_function_privilege('public', p, 'EXECUTE'))
                         from unnest(array['public.medication__primary_role()', 'public.medication__resident_home_ok(uuid)', 'public.medication__resident_left(uuid)']) p)
                 then 'PASS: the three internal helpers are executable by no client role' else 'FAIL: internal helper grants' end;
  return next case when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgname in ('trg_medication_delete_gate', 'trg_medication_log_delete_gate', 'trg_medication_delete_block_logs')) = 3
                 then 'PASS: the three delete triggers exist' else 'FAIL: delete triggers' end;
  return next case when (select count(*) from pg_trigger t where not t.tgisinternal and t.tgname = 'trg_medication_delete_gate' and t.tgtype & 1 = 0 and t.tgtype & 2 = 2 and t.tgtype & 8 = 8) = 1
                 then 'PASS: the gate is a BEFORE DELETE trigger that fires once per STATEMENT' else 'FAIL: gate trigger shape' end;

  -- 5. the screen's home rules, exactly (assignment.start_date and status; user_facility_access rows by email)
  -- 5a. home rows by email, case-insensitive: a caregiver with an upper-case row at f1 can log for r1
  insert into public.user_facility_access (user_id, user_email, facility_id) select uid, upper(email), f1 from rbac_t.seat where label = 'caregiver_nohome';
  v := rbac_t.as_seat('caregiver_nohome', format(ins_log, m1, r1));
  return next case when v = 'ok n=1' then 'PASS: a home row is matched by email, ignoring case' else 'FAIL: upper-case home row got ' || left(v, 120) end;
  -- 5b. two homes: a caregiver with rows at f1 AND f2 can log for r1 and for r2
  insert into public.user_facility_access (user_id, user_email, facility_id) select uid, email, f2 from rbac_t.seat where label = 'caregiver_nohome';
  v := rbac_t.as_seat('caregiver_nohome', format(ins_log, rbac_t.m('m2'), r2));
  return next case when v = 'ok n=1' then 'PASS: a caregiver with two home rows can act in both homes' else 'FAIL: second home got ' || left(v, 120) end;
  delete from public.user_facility_access where user_id = (select uid from rbac_t.seat where label = 'caregiver_nohome');
  -- 5c. an ACTIVE assignment decides the home even when a LATER-dated ended assignment points elsewhere (the screen takes the active one first)
  insert into public.bed (id, room_id) values ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000d2') on conflict (id) do nothing;
  insert into public.assignment (resident_id, bed_id, status, start_date) values (r1::uuid, '00000000-0000-0000-0000-0000000000e9', 'ended', '2026-06-01');
  v := rbac_t.as_seat('caregiverB', format(ins_log, m1, r1));
  return next case when v like '42501|%' then 'PASS: an active assignment at f1 beats a later ended assignment at f2 (caregiver at f2 is refused)' else 'FAIL: active-vs-latest got ' || left(v, 120) end;
  v := rbac_t.as_seat('caregiverA', format(ins_log, m1, r1));
  return next case when v = 'ok n=1' then 'PASS: ... and the caregiver at f1 is still allowed' else 'FAIL: active assignment got ' || left(v, 120) end;
  delete from public.assignment where resident_id = r1::uuid and status = 'ended';
  -- 5d. no assignment at all: nobody is "at home" (screen: no_home)
  v := rbac_t.as_seat('homeadminA', format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', rbac_t.m('r3')));
  return next case when v like '42501|%' then 'PASS: a resident with no assignment is at no home (home_admin refused)' else 'FAIL: no-assignment got ' || left(v, 120) end;
  -- 5e. the LATEST ended assignment decides for a resident with no active one (the former resident r4: ended at f1 -> a home_admin at f1 yes, at f2 no; a caregiver no)
  v := rbac_t.as_seat('homeadminA', format(ins_log, m6, rbac_t.m('r4')));
  return next case when v = 'ok n=1' then 'PASS: a former resident''s latest home counts for a home_admin there' else 'FAIL: former resident (home_admin A) got ' || left(v, 120) end;
  v := rbac_t.as_seat('homeadminB', format(ins_log, m6, rbac_t.m('r4')));
  return next case when v like '42501|%' then 'PASS: ... and not for a home_admin at another home' else 'FAIL: former resident (home_admin B) got ' || left(v, 120) end;
  v := rbac_t.as_seat('caregiverA', format(ins_log, m6, rbac_t.m('r4')));
  return next case when v like '42501|%' then 'PASS: a caregiver cannot act for a resident who has left' else 'FAIL: former resident (caregiver) got ' || left(v, 120) end;

  -- 6. PRIMARY role only for the home arms; legacy tokens are nothing
  v := rbac_t.as_seat('borrow_view', format(ins_log, m1, r1));
  return next case when v like '42501|%' then 'PASS: caregiver as an ADDITIONAL role cannot log (primary role only)' else 'FAIL: additional caregiver got ' || left(v, 120) end;
  v := rbac_t.as_seat('legacy', format(ins_log, m1, r1));
  return next case when v like '42501|%' then 'PASS: the legacy token care_home_staff (with a home row) cannot log' else 'FAIL: legacy got ' || left(v, 120) end;
  -- 6b. a home_admin may not UPDATE a log or delete anything
  v := rbac_t.as_seat('homeadminA', format('update public.medication_log set notes = ''x'' where id = %L', l1));
  return next case when v = 'ok n=0' then 'PASS: home_admin cannot update a log (0 rows)' else 'FAIL: home_admin log update got ' || left(v, 120) end;

  -- 7. the active-medication rule on log inserts, for an edit seat too
  v := rbac_t.as_seat('exec', format(ins_log, rbac_t.m('m4'), r1));
  return next case when v like '42501|%' then 'PASS: nobody logs a dose against a discontinued medication (executive refused)' else 'FAIL: discontinued got ' || left(v, 120) end;
  v := rbac_t.as_seat('exec', format(ins_log, rbac_t.m('m5'), r1));
  return next case when v = 'ok n=1' then 'PASS: a NULL-status medication counts as active' else 'FAIL: NULL status got ' || left(v, 120) end;
end $$;
