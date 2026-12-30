-- Checks. Each failure raises; the run prints PASS lines.
create or replace function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', msg; end if; raise notice 'PASS: %', msg; end $$;

do $$
declare r1 uuid := '00000000-0000-0000-0000-000000000001'; r2 uuid := '00000000-0000-0000-0000-000000000002';
  v jsonb; rv uuid; o uuid; f_bed uuid; f_pw uuid; f_hos uuid; rhf uuid;
begin
  perform pg_temp.ok((select count(*) from public.health_flag where upper(name) = 'BEDRIDDEN') = 1, 'BEDRIDDEN not duplicated (lower-case row already existed)');
  perform pg_temp.ok((select count(*) from public.health_flag where name = 'PRESSURE WOUND') = 1, 'PRESSURE WOUND added once');
  select id into f_bed from public.health_flag where upper(name) = 'BEDRIDDEN';
  select id into f_pw from public.health_flag where name = 'PRESSURE WOUND';
  select id into f_hos from public.health_flag where name = 'HOSPICE';

  -- Unrelated flag does nothing.
  insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name) select r1, id, name from public.health_flag where name = 'DEMENTIA';
  perform pg_temp.ok(not exists (select 1 from public.resident_care_order), 'dementia flag starts nothing');

  -- Bedridden flag (name left blank: looked up from the catalog) -> one active order, no task.
  insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name) values (r1, f_bed, '') returning id into rhf;
  perform pg_temp.ok((select count(*) from public.resident_care_order where resident_id = r1 and status = 'active') = 1, 'bedridden starts repositioning');
  -- Pressure wound added too -> still ONE line.
  insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name) values (r1, f_pw, 'PRESSURE WOUND');
  perform pg_temp.ok((select count(*) from public.resident_care_order where resident_id = r1) = 1, 'second flag does not add a second line');
  -- Remove bedridden, pressure wound remains -> no question.
  delete from public.resident_health_flag where id = rhf;
  perform pg_temp.ok(not exists (select 1 from public.resident_care_review where resident_id = r1), 'removing one flag while the other stays asks nothing');
  -- Remove pressure wound -> question + task to the overseer of home 13, line still active.
  delete from public.resident_health_flag where resident_id = r1 and health_flag_name = 'PRESSURE WOUND';
  perform pg_temp.ok((select count(*) from public.resident_care_review where resident_id = r1 and kind = 'flag_removed' and status = 'open') = 1, 'last flag removed opens a question');
  perform pg_temp.ok((select status from public.resident_care_order where resident_id = r1) = 'active', 'line is NOT ended automatically');
  perform pg_temp.ok((select assigned_to from public.task t join public.resident_care_review v on v.task_id = t.id where v.resident_id = r1) = '00000000-0000-0000-0000-0000000000a1', 'task goes to the home overseer');
  perform pg_temp.ok((select title from public.task where resident_id = r1) = 'Repositioning question - Home #13', 'task title has no health detail or name');

  -- Answering: caregiver (view) refused.
  select id into rv from public.resident_care_review where resident_id = r1 and status = 'open';
  perform set_config('t.level', 'view', true); perform set_config('t.role', 'caregiver', true); perform set_config('t.home_ok', 'yes', true);
  begin perform public.care_review_answer(rv, 'no', 'Healed, cleared by doctor'); perform pg_temp.ok(false, 'caregiver refused');
  exception when insufficient_privilege then perform pg_temp.ok(true, 'caregiver cannot answer'); end;
  -- Caregiver can read.
  v := public.care_order_read(r1);
  perform pg_temp.ok(jsonb_array_length(v->'orders') = 1 and (v->>'can_answer')::boolean = false, 'caregiver reads the line, cannot answer');
  -- Placement agent (no level, not overseer) cannot read.
  perform set_config('t.level', '', true); perform set_config('t.role', 'placement_agent', true);
  begin perform public.care_order_read(r1); perform pg_temp.ok(false, 'placement refused');
  exception when insufficient_privilege then perform pg_temp.ok(true, 'placement agent cannot read'); end;
  -- Overseer of another home refused; own home allowed.
  perform set_config('t.role', 'home_overseer', true); perform set_config('t.home_ok', 'no', true);
  begin perform public.care_review_answer(rv, 'yes'); perform pg_temp.ok(false, 'other overseer refused');
  exception when insufficient_privilege then perform pg_temp.ok(true, 'overseer of another home cannot answer'); end;
  perform set_config('t.home_ok', 'yes', true);
  perform pg_temp.ok((public.care_review_answer(rv, 'no', 'ok') ->> 'ok')::boolean = false, 'ending needs a real note');
  perform pg_temp.ok((public.care_review_answer(rv, 'no', 'Wound healed, doctor cleared') ->> 'ok')::boolean, 'overseer ends it with a note');
  perform pg_temp.ok((select status from public.resident_care_order where resident_id = r1) = 'ended', 'line ended, row kept');
  perform pg_temp.ok((select status from public.task where resident_id = r1) = 'approved', 'question task closed');

  -- Hospice on resident 2 (home 14 has no overseer) -> question, task to RSC, no line.
  insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name) values (r2, f_hos, 'HOSPICE');
  perform pg_temp.ok(not exists (select 1 from public.resident_care_order where resident_id = r2), 'hospice alone starts no line');
  perform pg_temp.ok((select t.assigned_to from public.task t where t.resident_id = r2) = '00000000-0000-0000-0000-0000000000a2', 'no overseer -> RSC');
  -- Hospice twice (second flag row) -> still one open question.
  insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name) values (r2, f_hos, 'HOSPICE');
  perform pg_temp.ok((select count(*) from public.resident_care_review where resident_id = r2) = 1, 'no duplicate question');
  -- Editor answers yes -> line starts.
  perform set_config('t.level', 'edit', true); perform set_config('t.role', 'resident_services_coordinator', true);
  perform pg_temp.ok((public.care_hospice_answer(r2, 'yes') ->> 'ok')::boolean, 'editor answers hospice yes');
  perform pg_temp.ok((select started_reason from public.resident_care_order where resident_id = r2 and status = 'active') = 'hospice_confirmed', 'hospice yes starts the line');
  v := public.care_order_read(r2);
  perform pg_temp.ok(v->>'room_level' = 'bedridden' and (v->>'has_hospice_flag')::boolean, 'read returns room level and flags');
  -- Bedridden flag now: still one line; manual end refused without note, works with note.
  insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name) values (r2, f_bed, 'BEDRIDDEN');
  perform pg_temp.ok((select count(*) from public.resident_care_order where resident_id = r2) = 1, 'bedridden on hospice-confirmed: one line');
  select id into o from public.resident_care_order where resident_id = r2 and status = 'active';
  perform pg_temp.ok((public.care_order_end(o, '') ->> 'ok')::boolean = false, 'manual end needs a note');
  perform pg_temp.ok((public.care_order_end(o, 'Moved to SNF care plan') ->> 'ok')::boolean, 'manual end with note');
  perform pg_temp.ok((select count(*) from public.resident_care_order where resident_id = r2) = 1, 'history row kept');

  -- Leads.
  insert into public.pre_assessment (resident_id, flag_hospice) values ('00000000-0000-0000-0000-0000000000d1', false);
  perform pg_temp.ok(not exists (select 1 from public.system_alert), 'no needs, no alert');
  update public.pre_assessment set flag_hospice = true;
  perform pg_temp.ok((select count(*) from public.system_alert where alert_type = 'lead_care_rate_check') = 1, 'hospice on lead raises rate check');
  perform pg_temp.ok((select notify_roles from public.system_alert) = array['home_director','app_manager'] and (select assigned_role from public.system_alert) = 'executive_director', 'goes to Home Director and executives');
  perform pg_temp.ok((select not promotable from public.system_alert), 'not promoted to a task / email');
  update public.system_alert set resolved_at = now();
  insert into public.in_person_assessment (resident_id, ambulatory_status) values ('00000000-0000-0000-0000-0000000000d1', 'Bedridden');
  perform pg_temp.ok((select count(*) from public.system_alert) = 1, 'once per lead, even after it was resolved');
  insert into public.in_person_assessment (resident_id, wounds_present) values ('00000000-0000-0000-0000-0000000000d2', true);
  perform pg_temp.ok((select count(*) from public.system_alert) = 1, 'placed lead raises nothing');
  perform pg_temp.ok(public.lead_carry_over_flag_name('bedridden') = 'BEDRIDDEN', 'carry-over maps bedridden to the new flag');

  -- A broken helper never stops the flag save.
  alter function public.appointment_task_home(uuid) rename to appointment_task_home_x;
  delete from public.resident_health_flag where resident_id = r2 and health_flag_name = 'HOSPICE';
  perform pg_temp.ok(true, 'flag delete still saved when a helper is missing');
  alter function public.appointment_task_home_x(uuid) rename to appointment_task_home;
end $$;

-- Grants.
select pg_temp.ok(not has_table_privilege('authenticated', 'public.resident_care_order', 'select'), 'no client grant on orders');
select pg_temp.ok(not has_function_privilege('anon', 'public.care_order_read(uuid)', 'execute'), 'anon cannot read');
select pg_temp.ok(has_function_privilege('authenticated', 'public.care_review_answer(uuid,text,text)', 'execute'), 'signed-in may call answer');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.care_order__task(uuid,uuid)', 'execute'), 'internal helpers closed');
