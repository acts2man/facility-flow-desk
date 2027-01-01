-- After 20261030180617: the conversion ignores its own lead; any other strong
-- match still stops it.
\set ON_ERROR_STOP 1
do $$
declare r jsonb; res record;
begin
  assert position('p_lead_id, ld.first_name' in pg_get_functiondef('public.convert_to_resident(uuid,uuid,date,boolean)'::regprocedure)) > 0,
         'definition carries the new value';

  r := public.convert_to_resident('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b2', '2026-10-30', false);
  assert (r->>'ok')::boolean and r->>'action' = 'create_resident', 'converted: ' || r::text;
  select * into res from resident where id = (r->>'resident_id')::uuid;
  assert res.source_lead_id = '00000000-0000-0000-0000-00000000000b', 'source_lead_id set';
  assert res.duplicate_override_reason is null, 'no override needed';
  assert (select status from lead where id = '00000000-0000-0000-0000-00000000000b') = 'placed', 'lead placed';
  raise notice 'after fix: own lead ignored, resident % created — passed', r->>'resident_id';
end $$;

-- A lead whose person is already a resident is still stopped.
do $$
declare v_hint text; v_lead uuid;
begin
  perform set_config('app.suppress_duplicate_check', 'on', true);
  insert into lead (first_name, last_name, date_of_birth, status)
  values ('George ', 'Cortiz-Chavez', '1962-05-28', 'decision') returning id into v_lead;
  perform set_config('app.suppress_duplicate_check', '', true);
  delete from assignment where bed_id = '00000000-0000-0000-0000-0000000000b2' and status = 'active';
  begin
    perform public.convert_to_resident(v_lead, '00000000-0000-0000-0000-0000000000b2', '2026-10-30', false);
    raise exception 'expected the George lead to be refused (already an active resident)';
  exception when check_violation then
    get stacked diagnostics v_hint = pg_exception_hint;
  end;
  assert v_hint = 'duplicate_person', 'other strong match still refuses';
  raise notice 'after fix: a different strong match still stops the conversion — passed';
end $$;
