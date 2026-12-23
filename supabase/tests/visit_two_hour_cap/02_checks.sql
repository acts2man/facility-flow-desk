-- Visits by home count: 1 -> 120, 2 -> 120, 3 -> 120, 4 -> 90. Practice the same. Practice rows only for active overseers.
create temp table r (check_name text, ok boolean);
do $$
declare n int; w public.walkthrough; j jsonb; v public.walkthrough_visit;
begin
  foreach n in array array[1,2,3,4] loop
    delete from public.stub_homes; insert into public.stub_homes values (n);
    insert into public.walkthrough values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), false, now(), 'p') returning * into w;
    perform public.walkthrough_visit__create(w, false, null);
    select * into v from public.walkthrough_visit where walkthrough_id = w.id;
    insert into r values (format('%s homes: real visit allowed %s', n, v.allowed_minutes::int), v.allowed_minutes = case when n = 4 then 90 else 120 end);
    insert into r values (format('%s homes: over rule matches allowed (home_count %s)', n, v.home_count), 360::numeric / v.home_count = v.allowed_minutes);
    insert into public.walkthrough values (gen_random_uuid(), gen_random_uuid(), null, true, null, null) returning * into w;
    j := public.visit_get(w.id);
    insert into r values (format('%s homes: practice allowed %s', n, j->>'allowed_minutes'), (j->>'allowed_minutes')::numeric = case when n = 4 then 90 else 120 end);
  end loop;
end $$;
insert into r select 'practice: active overseer A (email case differs) added, added_by null', exists (select 1 from public.overseer_practice_access where user_id='00000000-0000-0000-0000-000000000001' and added_by is null);
insert into r select 'practice: existing row B kept as it was', exists (select 1 from public.overseer_practice_access where user_id='00000000-0000-0000-0000-000000000002' and added_by='00000000-0000-0000-0000-0000000000aa');
insert into r select 'practice: inactive overseer C not added', not exists (select 1 from public.overseer_practice_access where user_id='00000000-0000-0000-0000-000000000003');
insert into r select 'practice: caregiver D not added', not exists (select 1 from public.overseer_practice_access where user_id='00000000-0000-0000-0000-000000000004');
insert into r select 'grants: anon cannot run visit_get', not has_function_privilege('anon', 'public.visit_get(uuid)', 'execute');
insert into r select 'grants: authenticated can run visit_get', has_function_privilege('authenticated', 'public.visit_get(uuid)', 'execute');
insert into r select 'grants: authenticated cannot run walkthrough_visit__create', not has_function_privilege('authenticated', 'public.walkthrough_visit__create(public.walkthrough, boolean, text)', 'execute');
select (case when ok then 'PASS ' else 'FAIL ' end) || check_name from r order by check_name;
