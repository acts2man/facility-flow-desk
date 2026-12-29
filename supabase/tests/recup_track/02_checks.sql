-- Checks for 20261229190500_anthem_recup_track.sql, run by scripts/verify-recup-track-sql.sh on a throwaway local
-- cluster after the migration. The block always ends in RAISE EXCEPTION. Uses a throwaway lead with a made-up name.
select set_config('recup.rsc_id', :'rsc_id', false);
do $chk$
declare
  v_rsc   uuid := current_setting('recup.rsc_id')::uuid;
  v_lead  uuid;
  v_payer uuid;
  v_home  uuid;
  v_fac   uuid;
  j       jsonb;
  out     text := '';
  pass    int := 0;
  fail    int := 0;
begin
  select id into v_payer from public.payer_alias where canonical = 'anthem_recuperative';
  if v_payer is null then raise exception 'payer missing'; end if;
  if (select automation_enabled or not manual_only from public.payer_alias where id = v_payer) then
    fail := fail + 1; out := out || E'\nFAIL payer automation not off';
  else pass := pass + 1; end if;
  select id into v_fac from public.facility where facility_type = 'main' and status = 'active' limit 1;

  perform set_config('app.suppress_duplicate_check', 'on', true);
  insert into public.lead (first_name, last_name, status, payer_alias_id)
  values ('Zzrecuptest', 'Qqdryrun', 'lead', v_payer) returning id into v_lead;

  -- a non-seat is refused
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    perform public.recup_track_get(v_lead);
    fail := fail + 1; out := out || E'\nFAIL non-seat read allowed';
  exception when insufficient_privilege then pass := pass + 1; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_rsc, 'role', 'authenticated')::text, true);
  j := public.recup_track_get(v_lead);
  if j->'track' = 'null'::jsonb and jsonb_array_length(j->'homes') >= 1 then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL get before start: ' || left(j::text, 200); end if;

  v_home := public.recup_home_save(jsonb_build_object('name', 'Zz Test Outside Home', 'license_number', '000000000', 'licensed_capacity', 6));
  j := public.recup_track_save(v_lead, jsonb_build_object('home_kind', 'outside_home', 'recup_home_id', v_home,
         'intake_date', (public.recup_today() - 5)::text, 'admission_date', (public.recup_today() - 4)::text));
  if j->'track'->>'recup_home_name' = 'Zz Test Outside Home' then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL home set'; end if;

  -- htns overdue (intake - 5 + 3 = 2 days ago) and progress (admission + 10) due items exist
  if exists (select 1 from jsonb_array_elements(j->'due') d where d->>'kind' = 'htns_referral'
             and (d->>'due_date')::date = public.recup_today() - 2) then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL htns due: ' || (j->'due')::text; end if;
  if exists (select 1 from jsonb_array_elements(j->'due') d where d->>'kind' = 'progress_update'
             and (d->>'due_date')::date = public.recup_today() + 6) then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL progress due'; end if;

  -- a task exists for the overdue htns duty, assigned to an RSC
  if exists (select 1 from public.task t where t.task_type = 'recup_duty' and t.assigned_to = v_rsc
              and t.title like 'Recuperative Care (Z.Q.)%Housing%') then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL htns task not created'; end if;

  -- recording it closes the task
  j := public.recup_record(v_lead, 'htns_referral', public.recup_today(), null);
  if not exists (select 1 from public.task t where t.task_type = 'recup_duty' and t.title like '%(Z.Q.)%Housing%'
                  and t.status = 'pending') then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL htns task still open'; end if;

  -- 92-day authorization refused, 91 accepted
  begin
    perform public.recup_authorization_save(v_lead, jsonb_build_object('start_date', (public.recup_today() - 4)::text,
              'end_date', (public.recup_today() + 87)::text, 'status', 'approved'));
    fail := fail + 1; out := out || E'\nFAIL 92 days accepted';
  exception when invalid_parameter_value then pass := pass + 1; end;
  j := public.recup_authorization_save(v_lead, jsonb_build_object('start_date', (public.recup_today() - 4)::text,
         'end_date', (public.recup_today() + 86)::text, 'status', 'approved', 'auth_number', 'TEST1'));
  if (j->>'cap_used')::int = 91 and j->'track'->>'status' = 'in_stay' then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL cap/status: ' || coalesce(j->>'cap_used','?') || ' ' || coalesce(j->'track'->>'status','?'); end if;
  if exists (select 1 from jsonb_array_elements(j->'due') d where d->>'kind' = 'reauthorization'
             and (d->>'due_date')::date = public.recup_today() + 56) then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL reauth due'; end if;

  -- reauth filed too early refused
  begin
    perform public.recup_authorization_save(v_lead, jsonb_build_object('kind', 'reauth', 'submitted_on', public.recup_today()::text,
              'start_date', (public.recup_today() + 87)::text, 'end_date', (public.recup_today() + 177)::text));
    fail := fail + 1; out := out || E'\nFAIL early reauth accepted';
  exception when invalid_parameter_value then pass := pass + 1; end;

  -- over-cap is reported (prior 100 days + 91)
  j := public.recup_track_save(v_lead, jsonb_build_object('prior_cap_days', 100));
  if (j->'track'->>'cap_used')::int = 191 then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL prior days cap ' || coalesce(j->'track'->>'cap_used','?'); end if;

  -- unplanned exit -> notice + summary duties
  j := public.recup_discharge(v_lead, public.recup_today(), 'unplanned', null);
  if (select count(*) from jsonb_array_elements(j->'due') d where d->>'kind' in ('unplanned_notice', 'discharge_summary')) = 2
     and not exists (select 1 from jsonb_array_elements(j->'due') d where d->>'kind' in ('progress_update', 'reauthorization'))
  then pass := pass + 1; else fail := fail + 1; out := out || E'\nFAIL exit duties ' || (j->'due')::text; end if;
  j := public.recup_record(v_lead, 'unplanned_notice', null, null);
  j := public.recup_record(v_lead, 'discharge_summary', null, null);
  if jsonb_array_length(j->'due') = 0 and j->'track'->>'status' = 'discharged' then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL after exit ' || (j->'due')::text; end if;

  -- outside home records
  perform public.recup_home_inspection_add(v_home, jsonb_build_object('inspected_on', public.recup_today()::text, 'result', 'findings'));
  perform public.recup_corrective_action_save(v_home, jsonb_build_object('finding', 'Test finding',
            'issued_on', public.recup_today()::text, 'due_on', (public.recup_today() + 14)::text));
  begin
    perform public.recup_home_document_add(v_home, 'mou', 'someone-else/mou/x.pdf', null);
    fail := fail + 1; out := out || E'\nFAIL foreign path accepted';
  exception when invalid_parameter_value then pass := pass + 1; end;
  j := public.recup_homes_overview();
  if exists (select 1 from jsonb_array_elements(j->'homes') h where h->>'id' = v_home::text
              and jsonb_array_length(h->'inspections') = 1 and jsonb_array_length(h->'corrective_actions') = 1)
  then pass := pass + 1; else fail := fail + 1; out := out || E'\nFAIL overview'; end if;

  -- an "our home" stay never wrote an assignment or a resident
  if not exists (select 1 from public.resident r where r.first_name = 'Zzrecuptest') then pass := pass + 1;
  else fail := fail + 1; out := out || E'\nFAIL resident created'; end if;

  -- the dry-run sync does not error
  j := public.recup_duty_sync(true, null);
  if (j->>'ok')::boolean then pass := pass + 1; else fail := fail + 1; out := out || E'\nFAIL sync'; end if;

  raise exception 'RECUP_PROOF pass=% fail=% %', pass, fail, out;
end
$chk$;
