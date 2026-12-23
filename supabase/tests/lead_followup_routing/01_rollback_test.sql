-- Lead follow-up routing: live proof. Run AFTER the migration text in the same batch
-- (assemble.sh). Always ends in RAISE EXCEPTION, so nothing persists.
do $$
declare
  v_agent  uuid;
  v_rsc    uuid;
  v_exec   uuid;
  v_lead   uuid;
  v_agents integer;
  v_res    jsonb;
  v_n      integer;
  v_t      uuid;
  v_fail   integer := 0;
  v_pass   integer := 0;
  v_log    text := '';
begin
  select up.id into v_agent from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment,false) and normalize_role(fa.assigned_role)='placement_agent' limit 1;
  select up.id into v_rsc from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment,false) and normalize_role(fa.assigned_role)='resident_services_coordinator' limit 1;
  select up.id into v_exec from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and not coalesce(up.exclude_from_task_assignment,false) and normalize_role(fa.assigned_role)='executive_director' limit 1;
  select count(*) into v_agents from lead_followup_recipients('department','placement');
  select id into v_lead from lead where status not in ('placed','closed_lost') limit 1;

  -- act as the placement agent
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- T1 targets readable
  v_res := lead_followup_targets();
  if jsonb_array_length(v_res->'departments') = 4 and jsonb_array_length(v_res->'people') > 0
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T1'; end if;

  -- T2 dry run writes nothing
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 2, 'call daughter');
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead;
  if (v_res->>'ok')::boolean and (v_res->>'dry_run')::boolean and v_n = 0
     and (v_res->>'would_create')::int = v_agents
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T2'; end if;

  -- T3 default = placement department, one task per agent
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 2, 'call daughter', null, null, false);
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending'
     and assigned_to = reviewer_id and department is null;
  if v_n = v_agents and v_agents > 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T3'; end if;
  if (select followup_route_kind from lead where id=v_lead) is null then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T3b'; end if;

  -- T4 re-route to the RSC role: old ones cancelled, one RSC task
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 3, null, 'role', 'resident_services_coordinator', false);
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='cancelled';
  if v_n = v_agents then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T4a'; end if;
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending' and assigned_to=v_rsc;
  if v_n = 1 and (select followup_route_kind from lead where id=v_lead)='role' then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T4b'; end if;

  -- T5 a specific person
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 3, null, 'person', v_exec::text, false);
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending';
  if v_n = 1 and exists (select 1 from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending' and assigned_to=v_exec)
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T5'; end if;

  -- T6 refusals: past date, unknown department, nobody holds role
  if not (lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date - 1, null, null, null, false)->>'ok')::boolean
     and not (lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 1, null, 'department', 'billing', false)->>'ok')::boolean
     and not (lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 1, null, 'role', 'no_such_role', false)->>'ok')::boolean
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T6'; end if;

  -- T7 sibling close: back to placement, approve one, the rest close
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 4, null, 'department', 'placement', false);
  perform set_config('role', 'postgres', true);
  select id into v_t from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending' limit 1;
  update task set status='approved', closed_at=now() where id=v_t;
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending';
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T7'; end if;

  -- T8 clear date cancels; lead closed cancels
  perform set_config('role', 'authenticated', true);
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 5, null, null, null, false);
  v_res := lead_followup_set(v_lead, null, null, null, null, false);
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending';
  if v_n = 0 and (v_res->>'cancelled')::int = v_agents then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T8'; end if;
  v_res := lead_followup_set(v_lead, (now() at time zone 'America/Los_Angeles')::date + 5, null, null, null, false);
  perform set_config('role', 'postgres', true);
  update lead set status='closed_lost' where id=v_lead;
  select count(*) into v_n from task where task_type='lead_followup' and source_entity_id=v_lead and status='pending';
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T9'; end if;

  -- T10 a login with no pipeline seat is refused
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform lead_followup_set(v_lead, null);
    v_fail := v_fail + 1; v_log := v_log || ' T10';
  exception when insufficient_privilege then v_pass := v_pass + 1;
  end;
  begin
    perform lead_followup_targets();
    v_fail := v_fail + 1; v_log := v_log || ' T11';
  exception when insufficient_privilege then v_pass := v_pass + 1;
  end;

  -- T12 anon has no execute
  perform set_config('role', 'postgres', true);
  if not has_function_privilege('anon', 'public.lead_followup_set(uuid,date,text,text,text,boolean)', 'execute')
     and not has_function_privilege('authenticated', 'public.lead_followup_recipients(text,text)', 'execute')
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_log := v_log || ' T12'; end if;

  raise exception 'ROLLBACK lead_followup_routing proof: % passed, % failed:%', v_pass, v_fail, v_log;
end $$;
