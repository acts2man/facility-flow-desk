do $test$
declare
  res text[] := '{}';
  u_a uuid; u_b uuid; u_out uuid; u_comp uuid; u_lead uuid; r1 uuid; r2 uuid; ncontact uuid;
  n int; v1 text; v2 text; lbl2 text; c1 bigint; c2 bigint; c3 bigint; lbl text; u uuid; cnt bigint;
begin
  select uid into u_a from tu where label='A'; select uid into u_b from tu where label='B'; select uid into u_out from tu where label='out';
  select uid into u_comp from tu where label='comp'; select uid into u_lead from tu where label='lead';
  select v into r1 from tmeta where k='r1'; select v into r2 from tmeta where k='r2';
  for lbl in select 'TEST USER ' || t.label || ': functional role=' || coalesce((select string_agg(fa.assigned_role, ',') from public.functional_assignment fa where lower(fa.user_email)=lower(t.email)), 'none') || '; platform role=' || coalesce((select role from public.user_profile where id=t.uid), '?') || '; tab grants=' || coalesce((select jsonb_array_length(tab_access) from public.user_profile where id=t.uid), 0) from tu t order by t.label loop res := res || lbl; end loop;
  perform pg_temp.as_user(u_out);   -- a caregiver saves a medication and a dose
  insert into public.medication (resident_id) values (r1);
  update public.medication set resident_id = r1 where resident_id = r1;
  reset role;
  perform pg_temp.as_user(u_a);     -- an overseer edits a medication
  update public.medication set resident_id = r1 where resident_id = r1;
  reset role;
  res := res || ('MAR audit rows for r1 so far: ' || (select count(*) from public.medication_audit where resident_id = r1));
  for lbl in select 'AUDIT ' || a.action || ' on ' || a.table_name || ' by effective=' || coalesce((select label from tu where uid = a.actor_id), a.actor_id::text, 'null') || ' real=' || coalesce((select label from tu where uid = a.real_actor_id), a.real_actor_id::text, 'null') || ' at ' || to_char(a.acted_at, 'HH24:MI:SS') from public.medication_audit a where a.resident_id = r1 order by a.acted_at, a.action loop res := res || lbl; end loop;
  perform pg_temp.as_user(u_out); res := res || ('caregiver can read the audit (expect 0 rows): ' || (select count(*) from public.medication_audit)); reset role;
  perform pg_temp.as_user(u_comp); res := res || ('compliance_manager can read the audit: ' || (select count(*) from public.medication_audit)); reset role;
  perform pg_temp.as_user(u_out);
  begin update public.medication_audit set action = 'update'; res := res || 'FAIL caregiver changed the audit'::text; exception when others then res := res || ('PASS caregiver cannot change the audit ' || sqlstate); end;
  reset role;
  begin update public.medication_audit set action = 'update'; res := res || 'FAIL table owner changed the audit'::text; exception when others then res := res || ('PASS even the owner cannot change the audit ' || sqlstate); end;
  -- (a) an audit failure must not block a save
  alter table public.medication_audit add constraint force_fail check (false) not valid;
  perform pg_temp.as_user(u_out);
  begin insert into public.medication (resident_id) values (r1); res := res || 'PASS caregiver medication save succeeded while the audit write was failing (a warning was raised)'::text;
  exception when others then res := res || ('FAIL a failing audit blocked the save ' || sqlstate); end;
  reset role;
  res := res || ('failed audit writes recorded in medication_audit_failure (expect 1): ' || (select count(*) from public.medication_audit_failure) || ' | last: ' || coalesce((select to_char(failed_at, 'HH24:MI:SS') || ' ' || error_state || ' ' || left(error_message, 70) from public.medication_audit_failure order by failed_at desc limit 1), 'none'));
  alter table public.medication_audit drop constraint force_fail;
  raise exception E'PART 1B - MAR AUDIT (rolled back)\n%', array_to_string(res, E'\n');
end $test$;
