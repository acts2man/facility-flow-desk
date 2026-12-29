-- Checks for 20261229190700 on the local fixture. Each check prints PASS or FAIL; the script ends with a count.
create temp table r (name text, ok boolean);
create function pg_temp.try_as(p_uid uuid, p_role text, p_sql text) returns text language plpgsql as $$
begin
  perform set_config('test.uid', coalesce(p_uid::text, ''), true);
  execute format('set local role %I', p_role);
  execute p_sql;
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate;
end $$;

-- 1. The migration's first run made exactly one task: overseer A, home 11 (12 is shared, 5 is the test home), listing Ann and Bob.
insert into r select 'first run: one task, home 11, Ann + Bob only',
  (select count(*) from task where task_type = 'overseer_pharmacy') = 1
  and exists (select 1 from task where task_type = 'overseer_pharmacy' and assigned_to = '00000000-0000-0000-0000-0000000000a1'
               and facility_id = '00000000-0000-0000-0000-000000000011' and title = 'Pick each resident''s pharmacy - Home #11'
               and description like '%- Ann Avery' || chr(10) || '- Bob Baker%' and description not like '%Cal%'
               and description not like '%Dee%' and reviewer_id = assigned_to and status = 'pending');

-- 2. A Team Lead (not an overseer) is refused by the setter.
insert into r select 'non-overseer refused (42501)',
  pg_temp.try_as('00000000-0000-0000-0000-0000000000d1', 'authenticated',
    $q$select public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-00000000f001')$q$) = '42501';

-- 3. Overseer C cannot set a resident in a home that is not hers.
insert into r select 'other home refused (42501)',
  pg_temp.try_as('00000000-0000-0000-0000-0000000000c1', 'authenticated',
    $q$select public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-00000000f001')$q$) = '42501';

-- 4. anon cannot run it at all.
insert into r select 'anon cannot execute',
  not has_function_privilege('anon', 'public.overseer_set_resident_pharmacy(uuid,uuid,text,text,text,text,text)', 'execute')
  and has_function_privilege('authenticated', 'public.overseer_set_resident_pharmacy(uuid,uuid,text,text,text,text,text)', 'execute');

-- 5. Overseer A sets Ann's pharmacy; only the pharmacy column changes.
create temp table before_ann as select first_name, last_name, status, notes from resident where id = '00000000-0000-0000-0000-0000000003a1';
create temp table set_ann as select pg_temp.try_as('00000000-0000-0000-0000-0000000000a1', 'authenticated',
    $q$select public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-00000000f001')$q$) as res;
insert into r select 'own resident: listed pharmacy saved (signed in as the overseer)',
  (select res from set_ann) = 'ok'
  and (select pharmacy_id from resident where id = '00000000-0000-0000-0000-0000000003a1') = '00000000-0000-0000-0000-00000000f001';
insert into r select 'nothing else on the resident row changed',
  (select row(first_name, last_name, status, notes)::text from resident where id = '00000000-0000-0000-0000-0000000003a1')
  = (select row(first_name, last_name, status, notes)::text from before_ann);

-- 6. A retired pharmacy is refused; the shared list is untouched.
do $$ declare v jsonb; begin
  perform set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', true);
  v := public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-00000000f002');
  insert into r select 'retired pharmacy refused', v->>'ok' = 'false' and (select pharmacy_id from resident where id = '00000000-0000-0000-0000-0000000003a2') is null;
  v := public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a2', null, '', '1 Main St');
  insert into r select 'write-in with no name refused', v->>'ok' = 'false';
  v := public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a2', null, 'Other');
  insert into r select 'write-in named "Other" refused', v->>'ok' = 'false';
end $$;
insert into r select 'shared list unchanged', (select count(*) from pharmacy) = 2 and (select is_active from pharmacy where name = 'Old Drug') = false;

-- 7. The daily run rewrites the list (Ann dropped).
select count(*) from public.generate_overseer_pharmacy_tasks(false);
insert into r select 'list updated (Ann off, Bob on)',
  (select description from task where task_type = 'overseer_pharmacy') like '%- Bob Baker%'
  and (select description from task where task_type = 'overseer_pharmacy') not like '%Ann Avery%';

-- 8. Write-in Other for Bob, then the run closes the task.
do $$ declare v jsonb; begin
  perform set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', true);
  v := public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a2', null, '  Corner Drug ', ' 1 Main St', '916-555-0100');
  insert into r select 'write-in saved and trimmed', v->>'ok' = 'true'
    and (select pharmacy_other_name = 'Corner Drug' and pharmacy_other_address = '1 Main St' and pharmacy_id is null
           from resident where id = '00000000-0000-0000-0000-0000000003a2');
  -- switching back to a listed pharmacy clears the write-in (the CHECK would refuse otherwise)
  v := public.overseer_set_resident_pharmacy('00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-00000000f001');
  insert into r select 'listed after write-in clears the write-in', v->>'ok' = 'true'
    and (select pharmacy_other_name is null and pharmacy_other_address is null from resident where id = '00000000-0000-0000-0000-0000000003a2');
end $$;
select count(*) from public.generate_overseer_pharmacy_tasks(false);
insert into r select 'closes itself when the list is empty',
  (select status = 'approved' and review_note like 'Closed automatically%' from task where task_type = 'overseer_pharmacy')
  and exists (select 1 from task_event where event = 'auto_closed');

-- 9. Same week: a closed task is not recreated when a resident needs one again; next week it is.
update resident set pharmacy_id = null where id = '00000000-0000-0000-0000-0000000003a2';
insert into r select 'same week: not recreated',
  (select action from public.generate_overseer_pharmacy_tasks(false) where home_number = '11') = 'skipped: closed earlier this week';
insert into r select 'dry run next week writes nothing',
  (select action from public.generate_overseer_pharmacy_tasks(true, current_date + 7) where home_number = '11') = 'would create'
  and (select count(*) from task where task_type = 'overseer_pharmacy') = 1;
create temp table nw as select action from public.generate_overseer_pharmacy_tasks(false, current_date + 7) where home_number = '11';
insert into r select 'next week: new task',
  (select action from nw) = 'created' and (select count(*) from task where task_type = 'overseer_pharmacy') = 2;

-- 10. Generator is not callable by signed-in users.
insert into r select 'generator revoked from authenticated and anon',
  not has_function_privilege('authenticated', 'public.generate_overseer_pharmacy_tasks(boolean,date)', 'execute')
  and not has_function_privilege('anon', 'public.generate_overseer_pharmacy_tasks(boolean,date)', 'execute');

select case when ok then 'PASS ' else 'FAIL ' end || name from r;
select count(*) filter (where ok) || ' PASS, ' || count(*) filter (where not ok or ok is null) || ' FAIL' from r;
