-- Fire extinguisher reminders: rolled-back proof. Runs AFTER the migration text in the same batch (assemble.sh) and
-- always ends in RAISE EXCEPTION, so nothing it creates is kept. Every check is a PASS/FAIL row in the error text.

create or replace function pg_temp.fx_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
end $$;

do $$
declare
  v_today   date := (now() at time zone 'America/Los_Angeles')::date;
  v_home    uuid := '19cab6ac-b9bc-4880-9b58-ece28b0a1fe5';  -- #12, one overseer on 2026-12-15
  v_bare    uuid := '007b37f7-b48d-4602-b690-d558a4fffca4';  -- #10, no overseer on 2026-12-15
  v_lead    uuid := '00e331ef-95d2-4d7a-bed9-96900b569ccf';  -- a Team Lead
  v_exec    uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';  -- an executive seat (platform admin)
  v_pa      uuid := 'cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b';  -- a placement agent
  v_ov      uuid;
  v_rec     uuid;
  v_rec2    uuid;
  v_n       int;
  v_m       int;
  v_task    record;
  v_err     text;
  v_d       date;
  v_b       boolean;
begin
  select r.user_id into v_ov from public.fire_extinguisher_recipients(v_home) r where r.routed_as = 'overseer' limit 1;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_ov is not null), false) then 'PASS ' else 'FAIL ' end || coalesce(('home #12 resolves to its overseer'), '?') || E'\n', true);

  -- T1: a record expiring in 60 days (entered by a Team Lead) makes the overseer's task at once
  perform pg_temp.fx_as(v_lead);
  set local role authenticated;
  insert into public.facility_fire_extinguisher_service (facility_id, service_date, expiration_date, vendor_name)
  values (v_home, v_today - 305, v_today + 60, 'PROOF vendor') returning id into v_rec;
  reset role;
  perform pg_temp.fx_as(null);
  select * into v_task from public.task where task_type = 'fire_extinguisher_service' and source_entity_id = v_rec;
  get diagnostics v_n = row_count;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_task.assigned_to = v_ov), false) then 'PASS ' else 'FAIL ' end || coalesce(('T1 task assigned to the home''s overseer'), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_task.due_date = v_today + 60 - 14), false) then 'PASS ' else 'FAIL ' end || coalesce(('T1 due date = expiration - 14 (' || v_task.due_date || ')'), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_task.description like '%expires on%' and v_task.description like '%Complete the service by:%'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T1 description shows expiration and complete-by: ' || left(v_task.description, 160)), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_task.facility_id = v_home and v_task.status = 'pending'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T1 task is pending and on home #12'), '?') || E'\n', true);

  -- T2: running the job twice creates no duplicate
  select count(*) into v_n from public.task where task_type = 'fire_extinguisher_service';
  perform * from public.generate_fire_extinguisher_tasks(false);
  perform * from public.generate_fire_extinguisher_tasks(false);
  select count(*) into v_m from public.task where task_type = 'fire_extinguisher_service';
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = v_m), false) then 'PASS ' else 'FAIL ' end || coalesce(('T2 two more runs created no task (' || v_n || ' -> ' || v_m || ')'), '?') || E'\n', true);

  -- T3a: the overseer cannot mark it done before the new dates exist, cannot read the records, cannot cancel
  perform pg_temp.fx_as(v_ov);
  set local role authenticated;
  begin
    update public.task set status = 'approved' where id = v_task.id;
    v_err := 'no error';
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_err like '42501%'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T3a overseer Mark done refused: ' || v_err), '?') || E'\n', true);
  begin
    update public.task set status = 'cancelled' where id = v_task.id;
    v_err := 'no error';
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_err like '42501%'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T3a overseer cancel refused: ' || v_err), '?') || E'\n', true);
  select count(*) into v_n from public.facility_fire_extinguisher_service;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 0), false) then 'PASS ' else 'FAIL ' end || coalesce(('T4 overseer reads 0 records (' || v_n || ')'), '?') || E'\n', true);
  begin
    insert into public.facility_fire_extinguisher_service (facility_id, expiration_date) values (v_home, v_today + 400);
    v_err := 'no error';
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_err like '42501%'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T4 overseer insert refused: ' || v_err), '?') || E'\n', true);
  reset role;
  perform pg_temp.fx_as(null);

  -- T4: a placement agent can neither read nor write
  perform pg_temp.fx_as(v_pa);
  set local role authenticated;
  select count(*) into v_n from public.facility_fire_extinguisher_service;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 0), false) then 'PASS ' else 'FAIL ' end || coalesce(('T4 placement agent reads 0 records (' || v_n || ')'), '?') || E'\n', true);
  begin
    insert into public.facility_fire_extinguisher_service (facility_id, expiration_date) values (v_home, v_today + 400);
    v_err := 'no error';
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_err like '42501%'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T4 placement agent insert refused: ' || v_err), '?') || E'\n', true);
  begin
    insert into public.task (title, task_type, status, source, priority) values ('forged', 'fire_extinguisher_service', 'pending', 'manual', 'normal');
    v_err := 'no error';
  exception when others then v_err := sqlstate || ' ' || sqlerrm;
  end;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_err like '42501%'), false) then 'PASS ' else 'FAIL ' end || coalesce(('hand-made reminder task refused: ' || v_err), '?') || E'\n', true);
  reset role;
  perform pg_temp.fx_as(null);

  -- a Team Lead cannot delete (admins only)
  perform pg_temp.fx_as(v_lead);
  set local role authenticated;
  delete from public.facility_fire_extinguisher_service where id = v_rec;
  get diagnostics v_n = row_count;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 0), false) then 'PASS ' else 'FAIL ' end || coalesce(('Team Lead delete matches 0 rows (' || v_n || ')'), '?') || E'\n', true);
  select count(*) into v_n from public.facility_fire_extinguisher_service where id = v_rec;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 1), false) then 'PASS ' else 'FAIL ' end || coalesce(('Team Lead reads the record'), '?') || E'\n', true);

  -- T3: entering the new service closes the task
  insert into public.facility_fire_extinguisher_service (facility_id, service_date, expiration_date)
  values (v_home, v_today, v_today + 365) returning id into v_rec2;
  reset role;
  perform pg_temp.fx_as(null);
  select status, review_note into v_task from public.task where id = v_task.id;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_task.status = 'approved'), false) then 'PASS ' else 'FAIL ' end || coalesce(('T3 new dates closed the task: ' || coalesce(v_task.status, '?') || ' / ' || coalesce(v_task.review_note, '')), '?') || E'\n', true);
  select count(*) into v_n from public.task where task_type = 'fire_extinguisher_service' and source_entity_id = v_rec2;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 0), false) then 'PASS ' else 'FAIL ' end || coalesce(('T3 the new record (a year out) raised no task'), '?') || E'\n', true);
  select count(*) into v_n from public.task_event e join public.task k on k.id = e.task_id
   where k.source_entity_id = v_rec and e.event in ('created', 'approved');
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 2), false) then 'PASS ' else 'FAIL ' end || coalesce(('task_event rows: created + approved (' || v_n || ')'), '?') || E'\n', true);

  -- home with no overseer goes to the Team Leads; an expired record is due today
  perform pg_temp.fx_as(v_exec);
  set local role authenticated;
  insert into public.facility_fire_extinguisher_service (facility_id, expiration_date) values (v_bare, v_today - 3) returning id into v_rec;
  reset role;
  perform pg_temp.fx_as(null);
  select count(*), min(due_date), bool_and(description like '%EXPIRED on%') into v_n, v_d, v_b
    from public.task where source_entity_id = v_rec;
  select count(*) into v_m from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false)
     and public.normalize_role(fa.assigned_role) = 'compliance_manager';
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = v_m and v_n > 0), false) then 'PASS ' else 'FAIL ' end || coalesce(('home #10 (no overseer) -> ' || v_n || ' Team Lead task(s), expected ' || v_m), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_d = v_today and v_b), false) then 'PASS ' else 'FAIL ' end || coalesce(('expired record -> due today and says EXPIRED (' || v_d || ')'), '?') || E'\n', true);

  -- a record far from expiring makes nothing
  insert into public.facility_fire_extinguisher_service (facility_id, expiration_date) values ('383e4806-a2bf-4a24-8ec8-0742db9f2762', v_today + 61) returning id into v_rec;
  select count(*) into v_n from public.task where source_entity_id = v_rec;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n = 0), false) then 'PASS ' else 'FAIL ' end || coalesce(('61 days out -> no task yet'), '?') || E'\n', true);
  perform * from public.generate_fire_extinguisher_tasks(false, v_today + 1);
  select count(*) into v_n from public.task where source_entity_id = v_rec;
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((v_n >= 1), false) then 'PASS ' else 'FAIL ' end || coalesce(('next day (60 out) the daily job raises it (' || v_n || ')'), '?') || E'\n', true);

  -- grants
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((not has_table_privilege('anon', 'public.facility_fire_extinguisher_service', 'select')), false) then 'PASS ' else 'FAIL ' end || coalesce(('anon has no select'), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((not has_function_privilege('anon', 'public.can_use_fire_extinguisher_records()', 'execute')), false) then 'PASS ' else 'FAIL ' end || coalesce(('anon cannot run the gate'), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((not has_function_privilege('authenticated', 'public.fire_extinguisher_sync_facility(uuid, boolean, date)', 'execute')), false) then 'PASS ' else 'FAIL ' end || coalesce(('signed-in cannot run sync directly'), '?') || E'\n', true);
  perform set_config('fx.r', coalesce(current_setting('fx.r', true), '') || case when coalesce((exists (select 1 from cron.job where jobname = 'fire-extinguisher-reminders-daily' and active)), false) then 'PASS ' else 'FAIL ' end || coalesce(('cron job registered and active (rolled back)'), '?') || E'\n', true);
end $$;

do $$
declare v text := current_setting('fx.r', true);
begin
  raise exception E'PROOF (rolled back): % failed
%', (length(v) - length(replace(v, 'FAIL ', ''))) / 5, v;
end $$;
