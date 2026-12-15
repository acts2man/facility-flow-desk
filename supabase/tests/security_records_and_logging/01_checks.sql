-- Rolled-back proof for 20261216004000_security_records_and_logging.sql. assemble.sh puts the migration text first;
-- this block always ends in RAISE EXCEPTION, so nothing it or the migration did is kept.
do $proof$
declare
  v_exec   uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';  -- executive_director (security seat)
  v_tl     uuid := '00e331ef-95d2-4d7a-bed9-96900b569ccf';  -- compliance_manager (not a security seat)
  v_pa     uuid := 'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b';  -- placement_agent
  v_ov     uuid := 'bfbe687a-fc4e-4089-a85c-ed788e33f0f2';  -- home_overseer
  v_res    uuid;
  v_inc    uuid;
  v_n      bigint;
  v_m      bigint;
  v_txt    text;
  v_j      jsonb;
  v_pass   int := 0;
  v_fail   int := 0;
  v_out    text := '';
  v_seats  int;
  v_al_before bigint;
  procedure_ok boolean;
begin
  select count(*) into v_seats from public.security_alert_recipients();

  -- helper: become a login
  -- (inline: set role + claims, then reset role)

  ----- 1. a security seat records an incident that must be reported; due time = detected + 24h
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.security_incident (title, description, date_detected, detected_at, external_report_required,
                                        created_by, external_report_due_at)
  values ('Proof incident', 'rolled back', current_date, now() - interval '20 hours', true,
          '00000000-0000-0000-0000-000000000000', now() + interval '99 days')
  returning id into v_inc;
  select count(*) into v_n from public.security_incident where id = v_inc;
  execute 'reset role';
  if v_n = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL exec_cannot_read'; end if;

  select count(*) into v_n from public.security_incident
   where id = v_inc and external_report_due_at = detected_at + interval '24 hours' and created_by = v_exec;
  if v_n = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL due_or_created_by_not_server_set'; end if;

  select count(*) into v_n from public.system_alert
   where alert_type = 'security_incident_logged' and source_entity_id = v_inc::text and resolved_at is null;
  if v_n = v_seats and v_seats > 0 then v_pass := v_pass + 1;
  else v_fail := v_fail + 1; v_out := v_out || format(' FAIL logged_alerts=%s seats=%s', v_n, v_seats); end if;

  select count(*) into v_n from public.system_alert
   where source_entity_id = v_inc::text and (title ilike '%Proof%' or description ilike '%rolled back%');
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL detail_leaked_into_system_alert'; end if;

  ----- 2. non-security seats: no read, no insert, no update
  foreach v_res in array array[v_tl, v_pa, v_ov] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_res, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into v_n from public.security_incident;
    update public.security_incident set title = 'hacked' where id = v_inc;
    get diagnostics v_m = row_count;
    procedure_ok := false;
    begin
      insert into public.access_review (review_quarter, review_year, start_date, reviewer_name, reviewer_email, scope)
      values (1, 2026, current_date, 'x', 'x@x.test', 'x');
    exception when insufficient_privilege then procedure_ok := true;
    end;
    execute 'reset role';
    if v_n = 0 and v_m = 0 and procedure_ok then v_pass := v_pass + 1;
    else v_fail := v_fail + 1; v_out := v_out || format(' FAIL nonseat %s read=%s upd=%s ins_refused=%s', v_res, v_n, v_m, procedure_ok); end if;
  end loop;

  ----- 3. no signed-in login (security seats included) holds the delete privilege on the four record tables
  --        (read from the grants, so the live run needs no delete statement)
  select count(*) into v_n from unnest(array['security_incident', 'access_review', 'business_associate_agreement',
                                             'risk_assessment']) t
   where has_table_privilege('authenticated', 'public.' || t, 'DELETE')
      or has_table_privilege('anon', 'public.' || t, 'SELECT');
  if v_n = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL delete_or_anon_grant=' || v_n; end if;

  ----- 4. the sweep (as the cron job: postgres, no login) raises "due soon" once, and is idempotent
  perform set_config('request.jwt.claims', '', true);
  v_j := public.security_incident_clock_sweep(true);
  select count(*) into v_n from public.security_alert where related_resource_id = v_inc::text;
  if (v_j ->> 'due_soon')::int >= 1 and v_n = 0 then v_pass := v_pass + 1;
  else v_fail := v_fail + 1; v_out := v_out || ' FAIL dry_run ' || v_j::text || ' wrote=' || v_n; end if;
  perform public.security_incident_clock_sweep(false);
  perform public.security_incident_clock_sweep(false);
  select count(*) into v_n from public.security_alert where related_resource_id = v_inc::text and alert_type = 'incident_report_due_soon';
  select count(*) into v_m from public.system_alert where alert_type = 'security_incident_due_soon' and source_entity_id = v_inc::text;
  if v_n = 1 and v_m = v_seats then v_pass := v_pass + 1;
  else v_fail := v_fail + 1; v_out := v_out || format(' FAIL sweep sec=%s sys=%s', v_n, v_m); end if;

  -- overdue
  update public.security_incident set detected_at = now() - interval '30 hours' where id = v_inc;
  perform public.security_incident_clock_sweep(false);
  select count(*) into v_n from public.security_alert where related_resource_id = v_inc::text and alert_type = 'incident_report_overdue';
  if v_n = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL overdue'; end if;

  ----- 5. a person records the report; the reminders close and the reporter is the signed-in seat
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  update public.security_incident set external_reported_at = now(), external_reported_by = v_tl where id = v_inc;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  perform public.security_incident_clock_sweep(false);
  select count(*) into v_n from public.system_alert where source_entity_id = v_inc::text and alert_domain = 'security' and resolved_at is null;
  select count(*) into v_m from public.security_alert where related_resource_id = v_inc::text and status = 'open';
  if v_n = 0 and v_m = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || format(' FAIL not_resolved sys=%s sec=%s', v_n, v_m); end if;
  select count(*) into v_n from public.security_incident where id = v_inc and external_reported_by = v_exec;
  if v_n = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL reported_by_spoofable'; end if;

  ----- 6. an access change is logged, without PIN data
  select count(*) into v_al_before from public.audit_log where event_category = 'security';
  update public.functional_assignment set additional_roles = coalesce(additional_roles, '[]'::jsonb) || '["proof_token"]'::jsonb
   where lower(user_email) = (select lower(email) from public.user_profile where id = v_pa);
  update public.user_profile set ssn_pin_locked_until = now() + interval '15 minutes' where id = v_pa;
  update public.user_facility_access set user_email = upper(user_email)
   where id = (select id from public.user_facility_access order by id limit 1);
  update public.user_profile set theme = coalesce(theme, '') || '' where id = v_pa;  -- not an access column: no row
  select count(*) - v_al_before into v_n from public.audit_log where event_category = 'security';
  select count(*) into v_m from public.audit_log where event_category = 'security'
     and (field_changes::text ilike '%ssn_pin_hash%' or field_changes::text ilike '%ssn_pin_attempts%');
  if v_n = 3 and v_m = 0 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || format(' FAIL access_log rows=%s pin_leak=%s', v_n, v_m); end if;
  select count(*) into v_n from public.security_alert where alert_type = 'pin_lockout' and related_resource_id = v_pa::text;
  if v_n = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL pin_lockout_alert'; end if;

  ----- 7. resident record view: one row per 15 minutes, actor from the session
  select id into v_res from public.resident order by created_at limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  v_j := public.record_resident_record_view(v_res, 'resident_detail');
  perform public.record_resident_record_view(v_res, 'resident_detail');
  perform public.record_resident_record_view(v_res, 'mobile_resident_detail');
  execute 'reset role';
  select count(*) into v_n from public.audit_log where event_category = 'access' and action = 'record_viewed'
     and actor_id = v_pa and resident_id = v_res::text and occurred_at > now() - interval '1 minute';
  if v_n = 2 and (v_j ->> 'logged')::boolean then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL view_rows=' || v_n; end if;

  ----- 8. access report: security seats only
  perform set_config('request.jwt.claims', json_build_object('sub', v_tl, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  procedure_ok := false;
  begin
    perform public.security_access_report();
  exception when insufficient_privilege then procedure_ok := true;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  v_j := public.security_access_report();
  execute 'reset role';
  select count(*) into v_n from public.user_profile;
  if procedure_ok and jsonb_array_length(v_j -> 'logins') = v_n and jsonb_array_length(v_j -> 'database_roles') >= 1
     and v_j::text not ilike '%pin_hash%' then v_pass := v_pass + 1;
  else v_fail := v_fail + 1; v_out := v_out || format(' FAIL report refused=%s logins=%s', procedure_ok, jsonb_array_length(v_j -> 'logins')); end if;

  ----- 9. activity_log: add still works, edits match nothing, removal blocked by a restrictive policy; anon gets nothing new
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.activity_log (action_type, entity_type, description) values ('proof', 'proof', 'rolled back');
  update public.activity_log set description = 'edited' where action_type = 'proof';
  get diagnostics v_n = row_count;
  execute 'reset role';
  -- removal is checked from the policy catalogue: a restrictive policy for that command whose test is false
  select count(*) into v_m from pg_policy p
   where p.polrelid = 'public.activity_log'::regclass and not p.polpermissive and p.polcmd = 'd'
     and pg_get_expr(p.polqual, p.polrelid) = 'false';
  if v_n = 0 and v_m = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || format(' FAIL activity_log upd=%s restrictive_removal_policy=%s', v_n, v_m); end if;

  execute 'set local role anon';
  procedure_ok := false;
  begin
    perform 1 from public.security_incident;
  exception when insufficient_privilege then procedure_ok := true;
  end;
  execute 'reset role';
  if procedure_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL anon_reads'; end if;

  ----- 10. cron job registered
  select count(*) into v_n from cron.job where jobname = 'security-incident-clock' and active;
  if v_n = 1 then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_out := v_out || ' FAIL cron'; end if;

  raise exception 'PROOF RESULT (rolled back): % pass, % fail.%', v_pass, v_fail, v_out;
end
$proof$;
