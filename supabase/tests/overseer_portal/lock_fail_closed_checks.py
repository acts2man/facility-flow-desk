#!/usr/bin/env python3
"""Writes the two check files of the migration-7 proof (the overseer lock fails closed):
  10a_lock_fail_closed_before.sql   temp tables, the target rows, and the BEFORE checks for 11 seats (run before migrations 1-7);
  10b_lock_fail_closed_after.sql    the AFTER checks for the same 11 seats, the MAR audit test, the made-up overseer (active, inactive, older
                                    second role row), an executive with an extra home_overseer row, the PASS/FAIL list, and PREPARE zz_lfc_report.
Both are plain ASCII. Nothing here talks to a database. Build the batch with assemble_lock_fail_closed_proof.sh (guard_build.py --ascii --rollback),
which runs everything inside BEGIN ... ROLLBACK and prints the report after the ROLLBACK.
Adapted from the 2026-12-03 rolled-back dry run (dryrun2) that found the fail-open cases; its checks are unchanged, the migration-7 tests are added.
usage: lock_fail_closed_checks.py   (writes the two files next to this script)
"""
import os
D = os.path.dirname(os.path.abspath(__file__))
SEATS = [
 ("app_manager","41e48971-5109-4b7f-b81c-02177f6cf06a","authenticated"),
 ("executive_director","7c46209b-2489-4f63-a2eb-8dacb8e0f1a0","authenticated"),
 ("accounting_manager","115f6bc1-ba33-400d-9dc2-c4a0e1c842e0","authenticated"),
 ("compliance_manager","89ee67c1-c54a-499b-856b-17b54e37dea9","authenticated"),
 ("home_admin","06e47972-6378-461c-8706-4d1204a95267","authenticated"),
 ("home_director","56e8c703-491b-4d22-98b5-cb982d92dd1a","authenticated"),
 ("office_manager","4e2c7f9b-da59-41a4-80e8-711fcaf3c0de","authenticated"),
 ("placement_agent","cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b","authenticated"),
 ("staff_no_functional_role","5f504def-f11a-4f98-a749-a0fe587c53a9","authenticated"),
 ("inactive_login","5a778935-69e0-4545-b5bb-112dea730ab9","authenticated"),
 ("anon",None,"anon"),
]
READS = ['resident','room','bed','accounting_invoice','facility_document','facility','care_home','care_home_file','functional_assignment',
 'user_facility_access','assignment','resident_document','resident_note','medication','medication_log','resident_alert','resident_health_flag',
 'resident_hold_event','resident_billing_flag','insurance_policy','resident_contact','resident_transportation','resident_transportation_profile',
 'lic602_record','lic603_record','lic625_record','resident_stay','move_history','facility_license','facility_licensing_visit',
 'billing_profile_operational','task','user_profile']
# (label, table, where-clause picking the target row, run as postgres in setup)
WRITES = [('resident','resident',"true"),('room','room',"true"),('bed','bed',"true"),('accounting_invoice','accounting_invoice',"true"),
 ('facility_document','facility_document',"true"),('facility','facility',"true"),('care_home','care_home',"true"),
 ('care_home_file_staff','care_home_file',"primary_entity_type='staff'"),('care_home_file_other','care_home_file',"primary_entity_type is distinct from 'staff'"),
 ('functional_assignment','functional_assignment',"true"),('user_facility_access','user_facility_access',"true"),('assignment','assignment',"status='active'"),
 ('resident_document','resident_document',"true"),('resident_contact','resident_contact',"true"),('medication','medication',"true"),
 ('insurance_policy','insurance_policy',"true"),('resident_note','resident_note',"true"),('lic602_record','lic602_record',"true"),
 ('medication_log','medication_log',"true"),
 ('task','task',"coalesce(task_type,'') not in ('legal_case','permit_item','licensing_item','recurring_task','walkthrough_item')")]

HOME_A = 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c'
HOME_B = '9dc95263-0e93-4909-ac53-c881b802c542'
OV_UID = '00000000-dead-4bee-8f00-202612030001'
OV_EMAIL = 'dryrun.overseer.20261203@example.invalid'

def checks_block(phase, seats):
    seat_rows = ",".join("(%s,%s,%s)" % (f"'{l}'", f"'{u}'::uuid" if u else "null::uuid", f"'{r}'") for l,u,r in seats)
    reads = ",".join(f"'{t}'" for t in READS)
    return f"""
do $chk$
declare s record; t text; n bigint; v text; acc jsonb; tg record; undo boolean; j jsonb; tgs jsonb; objs jsonb; ob record; res_folder uuid; fac_folder uuid;
begin
  select jsonb_agg(jsonb_build_object('label', label, 'tbl', tbl, 'id', id, 'newrow', newrow) order by label) into tgs from dr_target;
  select jsonb_agg(jsonb_build_object('label', label, 'id', id, 'bucket', bucket, 'name', name) order by label) into objs from dr_obj;
  select id into res_folder from dr_target where label = 'resident';
  select id into fac_folder from dr_target where label = 'facility';
  for s in select * from (values {seat_rows}) x(label, uid, pgrole) loop
    acc := '{{}}'::jsonb;
    begin
      perform set_config('request.jwt.claims', case when s.uid is null then '{{"role":"anon"}}' else json_build_object('sub', s.uid, 'role', 'authenticated')::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(s.uid::text, ''), true);
      perform set_config('request.jwt.claim.role', s.pgrole, true);
      execute format('set local role %I', s.pgrole);
      acc := acc || jsonb_build_object('_whoami', current_user || '/' || coalesce(auth.uid()::text, 'null'));
      foreach t in array array[{reads}] loop
        begin
          execute format('select count(*) from public.%I', t) into n; v := n::text;
        exception when others then v := 'ERR ' || sqlstate;
        end;
        acc := acc || jsonb_build_object('read:' || t, v);
      end loop;
      begin
        select coalesce(jsonb_object_agg(bucket_id, c), '{{}}'::jsonb) into j from (select bucket_id, count(*) c from storage.objects group by 1) z;
        acc := acc || jsonb_build_object('read:storage', j);
      exception when others then acc := acc || jsonb_build_object('read:storage', 'ERR ' || sqlstate);
      end;
      for tg in select * from jsonb_to_recordset(tgs) as x(label text, tbl text, id uuid, newrow jsonb) loop
        undo := false;
        begin
          execute format('update public.%I set id = id where id = %L', tg.tbl, tg.id);
          get diagnostics n = row_count; v := 'rows=' || n; undo := true;
          raise exception 'zz_undo';
        exception when others then
          if not undo then v := 'ERR ' || sqlstate; end if;
        end;
        acc := acc || jsonb_build_object('write:update:' || tg.label, v);
        -- INSERT a copy of the row with a new id (undone)
        undo := false;
        begin
          perform set_config('app.suppress_duplicate_check', 'on', true);
          if tg.newrow is null then v := 'no target row'; else
            execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, %L::jsonb)', tg.tbl, tg.tbl, tg.newrow);
            get diagnostics n = row_count; v := 'rows=' || n; end if;
          undo := true;
          raise exception 'zz_undo';
        exception when others then
          if not undo then v := 'ERR ' || sqlstate; end if;
        end;
        acc := acc || jsonb_build_object('write:insert:' || tg.label, v);
        -- DELETE the target row (undone)
        undo := false;
        begin
          execute format('delete from public.%I where id = %L', tg.tbl, tg.id);
          get diagnostics n = row_count; v := 'rows=' || n; undo := true;
          raise exception 'zz_undo';
        exception when others then
          if not undo then v := 'ERR ' || sqlstate; end if;
        end;
        acc := acc || jsonb_build_object('write:delete:' || tg.label, v);
      end loop;
      -- storage: add a file in three buckets, delete one existing file per bucket (all undone)
      for ob in select * from jsonb_to_recordset(coalesce(objs, '[]'::jsonb)) as x(label text, id uuid, bucket text, name text) loop
        undo := false;
        begin
          insert into storage.objects (bucket_id, name) values (ob.bucket,
            case ob.bucket when 'resident-documents' then res_folder::text when 'facility-documents' then fac_folder::text else 'zz-dryrun' end
            || '/zz-dryrun-' || gen_random_uuid() || '.pdf');
          get diagnostics n = row_count; v := 'rows=' || n; undo := true;
          raise exception 'zz_undo';
        exception when others then
          if not undo then v := 'ERR ' || sqlstate; end if;
        end;
        acc := acc || jsonb_build_object('storage:insert:' || ob.label, v);
        undo := false;
        begin
          perform set_config('storage.allow_delete_query', 'true', true);
          delete from storage.objects where id = ob.id;
          get diagnostics n = row_count; v := 'rows=' || n; undo := true;
          raise exception 'zz_undo';
        exception when others then
          if not undo then v := 'ERR ' || sqlstate; end if;
        end;
        acc := acc || jsonb_build_object('storage:delete:' || ob.label, v);
      end loop;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true);
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.role', '', true);
    exception when others then
      execute 'reset role';
      acc := acc || jsonb_build_object('_seat_error', sqlstate || ' ' || sqlerrm);
    end;
    insert into dr_result (phase, seat, checks) values ('{phase}', s.label, acc);
  end loop;
end $chk$;
"""

out = []
out.append("-- GENERATED by lock_fail_closed_checks.py. Part 1 of the migration-7 proof: setup and the BEFORE checks. Runs inside the guard's BEGIN ... ROLLBACK.")
out.append("create temp table dr_result (phase text, seat text, checks jsonb) on commit drop;")
out.append("create temp table dr_target (label text, tbl text, id uuid, newrow jsonb) on commit drop;\ncreate temp table dr_obj (label text, id uuid, bucket text, name text) on commit drop;")
out.append("create temp table dr_log (k text, v text, at timestamptz default clock_timestamp()) on commit drop;")
out.append("insert into dr_log (k, v) values ('start', txid_current()::text);")
for label, tbl, where in WRITES:
    out.append(f"insert into dr_target select '{label}', '{tbl}', t.id, to_jsonb(t) || jsonb_build_object('id', gen_random_uuid()) from (select 1) d left join lateral (select * from public.{tbl} where {where} order by id limit 1) t on true;")
out.append("insert into dr_obj select 'resident-documents', id, bucket_id, name from storage.objects where bucket_id = 'resident-documents' order by id limit 1;")
out.append("insert into dr_obj select 'facility-documents', id, bucket_id, name from storage.objects where bucket_id = 'facility-documents' order by id limit 1;")
out.append("insert into dr_obj select 'care-home-files', id, bucket_id, name from storage.objects where bucket_id = 'care-home-files' order by id limit 1;")
out.append(checks_block("before", SEATS))
open(D + "/10a_lock_fail_closed_before.sql", "w", newline="\n").write("\n".join(out) + "\n")
out = []
out.append("-- GENERATED by lock_fail_closed_checks.py. Part 2 of the migration-7 proof: AFTER checks, overseer and executive tests, report. Runs after migrations 1-7.")
out.append("insert into dr_log (k, v) values ('all_applied', 'true');")
out.append(checks_block("after", SEATS))
# overseer test
out.append("\ndo $mar$\ndeclare ok boolean; acc jsonb := '{}'::jsonb; s record; n bigint; v text; undo boolean; ml uuid; mlrow jsonb; a0 bigint; a1 bigint; f0 bigint; f1 bigint; aud jsonb;\nbegin\n  select l.v = 'true' into ok from dr_log l where l.k = 'all_applied';\n  if not coalesce(ok, false) then return; end if;\n  select id, newrow into ml, mlrow from dr_target where label = 'medication_log';\n  for s in select * from (values ('executive_director','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid),('home_admin','06e47972-6378-461c-8706-4d1204a95267'::uuid),('placement_agent','cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b'::uuid)) x(label, uid) loop\n    undo := false;\n    begin\n      select count(*) into a0 from public.medication_audit; select count(*) into f0 from public.medication_audit_failure;\n      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', 'authenticated')::text, true);\n      perform set_config('request.jwt.claim.sub', s.uid::text, true);\n      execute 'set local role authenticated';\n      update public.medication_log set notes = notes where id = ml; get diagnostics n = row_count; v := 'update rows=' || n;\n      execute format('insert into public.medication_log select * from jsonb_populate_record(null::public.medication_log, %L::jsonb)', mlrow);\n      get diagnostics n = row_count; v := v || ', insert rows=' || n;\n      delete from public.medication_log where id = (mlrow->>'id')::uuid; get diagnostics n = row_count; v := v || ', delete rows=' || n;\n      execute 'reset role';\n      select count(*) into a1 from public.medication_audit; select count(*) into f1 from public.medication_audit_failure;\n      select jsonb_agg(jsonb_build_object('action', action, 'table', table_name, 'actor_id', actor_id, 'real_actor_id', real_actor_id, 'has_old', old_row is not null, 'has_new', new_row is not null) order by acted_at, action)\n        into aud from public.medication_audit;\n      acc := acc || jsonb_build_object(s.label, jsonb_build_object('saves', v, 'audit_rows_added', a1 - a0, 'audit_failures_added', f1 - f0, 'audit_rows', aud));\n      undo := true; raise exception 'zz_undo';\n    exception when others then\n      if not undo then execute 'reset role'; acc := acc || jsonb_build_object(s.label, 'ERR ' || sqlstate || ' ' || sqlerrm); end if;\n    end;\n  end loop;\n  -- can a signed-in executive edit or delete an audit row? (append-only check)\n  undo := false;\n  begin\n    update public.medication_log set notes = notes where id = ml;\n    perform set_config('request.jwt.claims', json_build_object('sub', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'role', 'authenticated')::text, true);\n    perform set_config('request.jwt.claim.sub', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', true);\n    execute 'set local role authenticated';\n    select count(*) into n from public.medication_audit; v := 'exec sees ' || n || ' audit rows';\n    begin delete from public.medication_audit; get diagnostics n = row_count; v := v || ', delete rows=' || n;\n    exception when others then v := v || ', delete ERR ' || sqlstate; end;\n    begin update public.medication_audit set action = action; get diagnostics n = row_count; v := v || ', update rows=' || n;\n    exception when others then v := v || ', update ERR ' || sqlstate; end;\n    execute 'reset role';\n    begin delete from public.medication_audit; get diagnostics n = row_count; v := v || ', postgres delete rows=' || n;\n    exception when others then v := v || ', postgres delete ERR ' || sqlstate || ' ' || sqlerrm; end;\n    undo := true; raise exception 'zz_undo';\n  exception when others then\n    if not undo then execute 'reset role'; v := 'ERR ' || sqlstate || ' ' || sqlerrm; end if;\n  end;\n  acc := acc || jsonb_build_object('append_only', v);\n  insert into dr_result (phase, seat, checks) values ('mar', 'medication_audit', acc);\nexception when others then\n  execute 'reset role';\n  insert into dr_log (k, v) values ('mar_test_ERROR', sqlstate || ' ' || sqlerrm);\nend $mar$;\n")
reads = ",".join(f"'{t}'" for t in READS)
out.append(f"""
do $ov$
declare ok boolean; acc jsonb := '{{}}'::jsonb; t text; n bigint; v text; undo boolean; j jsonb;
  inv_target uuid; home_res uuid[]; a_assign uuid; a_res uuid; bed_b uuid; bed_a_other uuid; other_res uuid; inv_total bigint; rooms_a bigint; beds_a bigint; res_all bigint;
  room_ids_a uuid[]; bed_ids_a uuid[]; care_homes_a bigint; facdocs_a bigint;
begin
  select l.v = 'true' into ok from dr_log l where l.k = 'all_applied';
  if not coalesce(ok, false) then insert into dr_log (k, v) values ('overseer_test', 'SKIPPED: migrations did not all apply'); return; end if;
  -- facts about the real data, read as postgres BEFORE switching
  select array_agg(distinct r.id) into home_res from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
    where rm.facility_id = '{HOME_A}' and r.status = 'active' and not coalesce(r.is_soft_deleted, false);
  select a.id, a.resident_id into a_assign, a_res from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
    where rm.facility_id = '{HOME_A}' and a.status = 'active' and a.resident_id = any(home_res) order by a.id limit 1;
  select b.id into bed_b from public.bed b join public.room rm on rm.id = b.room_id where rm.facility_id = '{HOME_B}' order by b.id limit 1;
  select b.id into bed_a_other from public.bed b join public.room rm on rm.id = b.room_id
    where rm.facility_id = '{HOME_A}' and b.id <> (select bed_id from public.assignment where id = a_assign) order by b.id limit 1;
  select count(*) into inv_total from public.accounting_invoice;
  select r.id into other_res from public.resident r where not (r.id = any(home_res)) order by r.id limit 1;
  select id into inv_target from dr_target where label = 'accounting_invoice';
  select count(*) into rooms_a from public.room where facility_id = '{HOME_A}';
  select count(*) into beds_a from public.bed b join public.room rm on rm.id = b.room_id where rm.facility_id = '{HOME_A}';
  select count(*) into res_all from public.resident;
  select coalesce(array_agg(id), '{{}}') into room_ids_a from public.room where facility_id = '{HOME_A}';
  select coalesce(array_agg(b.id), '{{}}') into bed_ids_a from public.bed b where b.room_id = any(room_ids_a);
  select count(*) into care_homes_a from public.care_home where facility_id = '{HOME_A}';
  select count(*) into facdocs_a from public.facility_document where facility_id = '{HOME_A}';
  acc := acc || jsonb_build_object('fact:home_a_care_homes', care_homes_a, 'fact:home_a_facility_documents', facdocs_a);
  acc := acc || jsonb_build_object('fact:home_a_active_residents', cardinality(home_res), 'fact:residents_total', res_all,
    'fact:invoices_total', inv_total, 'fact:home_a_rooms', rooms_a, 'fact:home_a_beds', beds_a,
    'fact:test_assignment', a_assign, 'fact:bed_in_other_home', bed_b, 'fact:other_bed_in_own_home', bed_a_other);
  -- made-up login, inside this transaction only
  begin
    insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, raw_app_meta_data, raw_user_meta_data, email_confirmed_at)
    values ('{OV_UID}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '{OV_EMAIL}', now(), now(), '{{}}', '{{}}', now());
    insert into public.user_profile (id, email) values ('{OV_UID}', '{OV_EMAIL}') on conflict (id) do nothing;
    update public.user_profile set is_active = true, first_name = 'Dryrun', last_name = 'Overseer' where id = '{OV_UID}';
    insert into public.functional_assignment (user_email, assigned_role) values ('{OV_EMAIL}', 'home_overseer');
    insert into public.user_facility_access (user_id, user_email, facility_id) values ('{OV_UID}', '{OV_EMAIL}', '{HOME_A}');
  exception when others then
    insert into dr_log (k, v) values ('overseer_fixture_FAILED', sqlstate || ' ' || sqlerrm); return;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', '{OV_UID}', 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '{OV_UID}', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';
  acc := acc || jsonb_build_object('_whoami', current_user || '/' || auth.uid(), 'lock_applies', public.overseer_lock_applies(),
    'my_access_homes', (public.overseer_portal_my_access())->'homes');
  foreach t in array array[{reads}] loop
    begin execute format('select count(*) from public.%I', t) into n; v := n::text;
    exception when others then v := 'ERR ' || sqlstate; end;
    acc := acc || jsonb_build_object('read:' || t, v);
  end loop;
  begin
    select coalesce(jsonb_object_agg(bucket_id, c), '{{}}'::jsonb) into j from (select bucket_id, count(*) c from storage.objects group by 1) z;
    acc := acc || jsonb_build_object('read:storage', j);
  exception when others then acc := acc || jsonb_build_object('read:storage', 'ERR ' || sqlstate); end;
  select count(*) into n from public.resident where not (id = any(home_res));
  acc := acc || jsonb_build_object('residents_visible_outside_her_home', n);
  select count(*) into n from public.resident where id = any(home_res);
  acc := acc || jsonb_build_object('her_home_residents_visible', n);
  select count(*) into n from public.room where facility_id <> '{HOME_A}';
  acc := acc || jsonb_build_object('rooms_visible_outside_her_home', n);
  select count(*) into n from public.billing_profile_operational where not (resident_id = any(home_res));
  acc := acc || jsonb_build_object('billing_profile_operational_outside_her_home', n);
  -- move her own resident to a bed in ANOTHER home
  undo := false;
  begin
    update public.assignment set bed_id = bed_b where id = a_assign; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate || ' ' || sqlerrm; end if; end;
  acc := acc || jsonb_build_object('write:move_own_resident_to_bed_in_other_home', v);
  -- control: same assignment to another bed in HER home
  undo := false;
  begin
    update public.assignment set bed_id = bed_a_other where id = a_assign; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate || ' ' || sqlerrm; end if; end;
  acc := acc || jsonb_build_object('write:control_move_to_other_bed_in_own_home', v);
  -- try to change any invoice
  undo := false;
  begin
    update public.accounting_invoice set id = id where id = inv_target; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:update_invoice', v);

  -- deletes and adds she should not be able to make
  undo := false; begin delete from public.assignment where id = a_assign; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:delete_own_assignment', v);
  undo := false; begin insert into public.assignment (resident_id, bed_id, status, start_date) values (a_res, bed_b, 'active', current_date); get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate || ' ' || sqlerrm; end if; end;
  acc := acc || jsonb_build_object('write:insert_assignment_bed_other_home', v);
  undo := false; begin insert into public.assignment (resident_id, bed_id, status, start_date) values (a_res, bed_a_other, 'active', current_date); get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate || ' ' || sqlerrm; end if; end;
  acc := acc || jsonb_build_object('write:control_insert_assignment_bed_own_home', v);
  undo := false; begin delete from public.facility where id = '{HOME_A}'; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:delete_her_home_facility', v);
  undo := false; begin update public.facility set name = name where id = '{HOME_A}'; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:update_her_home_facility', v);
  undo := false; begin insert into public.user_facility_access (user_id, user_email, facility_id) values ('{OV_UID}', '{OV_EMAIL}', '{HOME_B}'); get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:give_herself_another_home', v);
  undo := false; begin update public.resident_document set document_type = document_type where resident_id = a_res; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:update_her_residents_documents', v);
  undo := false; begin delete from public.resident_document where resident_id = a_res; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('write:delete_her_residents_documents', v);
  undo := false; begin insert into storage.objects (bucket_id, name) values ('resident-documents', a_res::text || '/zz-dryrun-' || gen_random_uuid() || '.pdf'); get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('storage:add_file_her_resident_folder', v);
  undo := false; begin insert into storage.objects (bucket_id, name) values ('resident-documents', other_res::text || '/zz-dryrun-' || gen_random_uuid() || '.pdf'); get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('storage:add_file_other_resident_folder', v);
  undo := false; begin insert into storage.objects (bucket_id, name) values ('care-home-files', 'zz-dryrun/' || gen_random_uuid() || '.pdf'); get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('storage:add_file_care_home_files', v);
  undo := false; begin perform set_config('storage.allow_delete_query', 'true', true); delete from storage.objects where bucket_id = 'resident-documents' and split_part(name, '/', 1) = a_res::text; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('storage:delete_her_residents_files', v);
  undo := false; begin update storage.objects set name = name where bucket_id = 'resident-documents' and split_part(name, '/', 1) = a_res::text; get diagnostics n = row_count; v := 'rows=' || n; undo := true; raise exception 'zz_undo';
  exception when others then if not undo then v := 'ERR ' || sqlstate; end if; end;
  acc := acc || jsonb_build_object('storage:replace_her_residents_files', v);
  execute 'reset role';
  -- the same login, set INACTIVE (lock rule reads is_active)
  update public.user_profile set is_active = false where id = '{OV_UID}';
  execute 'set local role authenticated';
  acc := acc || jsonb_build_object('inactive:lock_applies', public.overseer_lock_applies(),
    'inactive:residents_visible', (select count(*) from public.resident), 'inactive:invoices_visible', (select count(*) from public.accounting_invoice),
    'inactive:rooms_visible', (select count(*) from public.room), 'inactive:rooms_outside', (select count(*) from public.room where not (id = any(room_ids_a))),
    'inactive:beds_visible', (select count(*) from public.bed), 'inactive:beds_outside', (select count(*) from public.bed where not (id = any(bed_ids_a))),
    'inactive:facility_visible', (select count(*) from public.facility), 'inactive:facility_outside', (select count(*) from public.facility where id <> '{HOME_A}'),
    'inactive:care_home_visible', (select count(*) from public.care_home), 'inactive:care_home_outside', (select count(*) from public.care_home where facility_id is distinct from '{HOME_A}'),
    'inactive:facility_document_visible', (select count(*) from public.facility_document), 'inactive:facility_document_outside', (select count(*) from public.facility_document where facility_id is distinct from '{HOME_A}'));
  execute 'reset role';
  update public.user_profile set is_active = true where id = '{OV_UID}';
  -- an OLDER second role row for the same login
  begin
    insert into public.functional_assignment (user_email, assigned_role, created_at) values ('{OV_EMAIL}', 'caregiver', now() - interval '1 day');
    execute 'set local role authenticated';
    acc := acc || jsonb_build_object('older_second_role:lock_applies', public.overseer_lock_applies(),
    'older_second_role:residents_visible', (select count(*) from public.resident), 'older_second_role:invoices_visible', (select count(*) from public.accounting_invoice),
    'older_second_role:rooms_visible', (select count(*) from public.room), 'older_second_role:rooms_outside', (select count(*) from public.room where not (id = any(room_ids_a))),
    'older_second_role:beds_visible', (select count(*) from public.bed), 'older_second_role:beds_outside', (select count(*) from public.bed where not (id = any(bed_ids_a))),
    'older_second_role:facility_visible', (select count(*) from public.facility), 'older_second_role:facility_outside', (select count(*) from public.facility where id <> '{HOME_A}'),
    'older_second_role:care_home_visible', (select count(*) from public.care_home), 'older_second_role:care_home_outside', (select count(*) from public.care_home where facility_id is distinct from '{HOME_A}'),
    'older_second_role:facility_document_visible', (select count(*) from public.facility_document), 'older_second_role:facility_document_outside', (select count(*) from public.facility_document where facility_id is distinct from '{HOME_A}'));
    execute 'reset role';
  exception when others then execute 'reset role'; acc := acc || jsonb_build_object('older_second_role', 'ERR ' || sqlstate || ' ' || sqlerrm);
  end;
  execute 'reset role';
  insert into dr_result (phase, seat, checks) values ('overseer', 'made_up_home_overseer', acc);
exception when others then
  execute 'reset role';
  insert into dr_log (k, v) values ('overseer_test_ERROR', sqlstate || ' ' || sqlerrm);
end $ov$;
""")
# NEW for migration 7: an executive (real login, read-only use) given an EXTRA home_overseer row inside this transaction.
EXEC_UID = '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'
out.append(f"""
do $ex$
declare acc jsonb := '{{}}'::jsonb; em text;
begin
  select email into em from public.user_profile where id = '{EXEC_UID}';
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', '{EXEC_UID}', 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '{EXEC_UID}', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';
  acc := acc || jsonb_build_object('control:lock_applies', public.overseer_lock_applies(),
    'control:residents_visible', (select count(*) from public.resident), 'control:invoices_visible', (select count(*) from public.accounting_invoice),
    'control:rooms_visible', (select count(*) from public.room));
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  insert into public.functional_assignment (user_email, assigned_role) values (em, 'home_overseer');
  acc := acc || jsonb_build_object('fact:extra_row_added_for_exec', true,
    'fact:exec_role_rows', (select jsonb_agg(public.normalize_role(assigned_role) order by created_at) from public.functional_assignment where lower(user_email) = lower(em)));
  perform set_config('request.jwt.claims', json_build_object('sub', '{EXEC_UID}', 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '{EXEC_UID}', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';
  acc := acc || jsonb_build_object('extra_row:lock_applies', public.overseer_lock_applies(),
    'extra_row:residents_visible', (select count(*) from public.resident), 'extra_row:invoices_visible', (select count(*) from public.accounting_invoice),
    'extra_row:rooms_visible', (select count(*) from public.room));
  execute 'reset role';
  insert into dr_result (phase, seat, checks) values ('exec_extra', 'executive_director_with_extra_home_overseer_row', acc);
exception when others then
  execute 'reset role';
  insert into dr_log (k, v) values ('exec_extra_test_ERROR', sqlstate || ' ' || sqlerrm);
end $ex$;
""")
out.append("insert into dr_log (k, v) values ('before_rollback', txid_current()::text);")
out.append("""
do $rep$
declare rep jsonb; ov jsonb; ex jsonb; diffs jsonb; seats_b int; seats_a int; seat_err int; t jsonb := '[]'::jsonb; npass int; nfail int;
begin
  select checks into ov from dr_result where phase = 'overseer';
  select checks into ex from dr_result where phase = 'exec_extra';
  ov := coalesce(ov, '{}'::jsonb); ex := coalesce(ex, '{}'::jsonb);
  select coalesce(jsonb_agg(jsonb_build_object('seat', b.seat, 'check', kv.key, 'before', kv.value, 'after', a.checks -> kv.key)), '[]'::jsonb) into diffs
    from dr_result b join dr_result a on a.seat = b.seat and a.phase = 'after'
    cross join lateral jsonb_each(b.checks) kv
    where b.phase = 'before' and (a.checks -> kv.key) is distinct from kv.value;
  select count(*) into seats_b from dr_result where phase = 'before';
  select count(*) into seats_a from dr_result where phase = 'after';
  select count(*) into seat_err from dr_result where phase in ('before', 'after') and checks ? '_seat_error';
  t := t || jsonb_build_object('test', 'inactive_overseer_locked_no_residents_no_invoices_only_her_home',
    'result', case when ov->>'inactive:lock_applies' = 'true' and ov->>'inactive:residents_visible' = '0' and ov->>'inactive:invoices_visible' = '0'
                    and ov->>'inactive:rooms_visible' = ov->>'fact:home_a_rooms' and ov->>'inactive:rooms_outside' = '0'
                    and ov->>'inactive:beds_outside' = '0' and ov->>'inactive:facility_outside' = '0' and ov->>'inactive:care_home_outside' = '0'
                    and ov->>'inactive:facility_document_outside' = '0' then 'PASS' else 'FAIL' end,
    'got', jsonb_build_object('lock_applies', ov->'inactive:lock_applies', 'residents_visible', ov->'inactive:residents_visible', 'invoices_visible', ov->'inactive:invoices_visible', 'rooms_visible', ov->'inactive:rooms_visible', 'rooms_outside', ov->'inactive:rooms_outside', 'beds_visible', ov->'inactive:beds_visible', 'beds_outside', ov->'inactive:beds_outside', 'facility_visible', ov->'inactive:facility_visible', 'facility_outside', ov->'inactive:facility_outside', 'care_home_visible', ov->'inactive:care_home_visible', 'care_home_outside', ov->'inactive:care_home_outside', 'facility_document_visible', ov->'inactive:facility_document_visible', 'facility_document_outside', ov->'inactive:facility_document_outside',
      'her_home_rooms', ov->'fact:home_a_rooms', 'her_home_beds', ov->'fact:home_a_beds', 'her_home_care_homes', ov->'fact:home_a_care_homes', 'her_home_facility_documents', ov->'fact:home_a_facility_documents')));
  t := t || jsonb_build_object('test', 'older_second_role_overseer_locked_no_residents_no_invoices_only_her_home',
    'result', case when ov->>'older_second_role:lock_applies' = 'true' and ov->>'older_second_role:residents_visible' = '0' and ov->>'older_second_role:invoices_visible' = '0'
                    and ov->>'older_second_role:rooms_visible' = ov->>'fact:home_a_rooms' and ov->>'older_second_role:rooms_outside' = '0'
                    and ov->>'older_second_role:beds_outside' = '0' and ov->>'older_second_role:facility_outside' = '0' and ov->>'older_second_role:care_home_outside' = '0'
                    and ov->>'older_second_role:facility_document_outside' = '0' then 'PASS' else 'FAIL' end,
    'got', jsonb_build_object('lock_applies', ov->'older_second_role:lock_applies', 'residents_visible', ov->'older_second_role:residents_visible', 'invoices_visible', ov->'older_second_role:invoices_visible', 'rooms_visible', ov->'older_second_role:rooms_visible', 'rooms_outside', ov->'older_second_role:rooms_outside', 'beds_visible', ov->'older_second_role:beds_visible', 'beds_outside', ov->'older_second_role:beds_outside', 'facility_visible', ov->'older_second_role:facility_visible', 'facility_outside', ov->'older_second_role:facility_outside', 'care_home_visible', ov->'older_second_role:care_home_visible', 'care_home_outside', ov->'older_second_role:care_home_outside', 'facility_document_visible', ov->'older_second_role:facility_document_visible', 'facility_document_outside', ov->'older_second_role:facility_document_outside',
      'her_home_rooms', ov->'fact:home_a_rooms', 'her_home_beds', ov->'fact:home_a_beds', 'her_home_care_homes', ov->'fact:home_a_care_homes', 'her_home_facility_documents', ov->'fact:home_a_facility_documents')));
  t := t || jsonb_build_object('test', 'active_overseer_unchanged_all_her_home_residents_none_outside',
    'result', case when ov->>'lock_applies' = 'true' and (ov->>'her_home_residents_visible')::int = (ov->>'fact:home_a_active_residents')::int and (ov->>'fact:home_a_active_residents')::int > 0
                    and ov->>'residents_visible_outside_her_home' = '0' and ov->>'rooms_visible_outside_her_home' = '0' then 'PASS' else 'FAIL' end,
    'got', jsonb_build_object('lock_applies', ov->'lock_applies', 'her_home_residents_visible', ov->'her_home_residents_visible', 'her_home_active_residents', ov->'fact:home_a_active_residents',
      'outside_residents', ov->'residents_visible_outside_her_home', 'outside_rooms', ov->'rooms_visible_outside_her_home', 'invoices', ov->'read:accounting_invoice'));
  t := t || jsonb_build_object('test', 'active_overseer_home_count_is_14_as_on_2026_12_03',
    'result', case when ov->>'her_home_residents_visible' = '14' and ov->>'fact:home_a_active_residents' = '14' then 'PASS' else 'FAIL' end,
    'got', jsonb_build_object('visible', ov->'her_home_residents_visible', 'of', ov->'fact:home_a_active_residents'));
  t := t || jsonb_build_object('test', 'differences_non_overseer_empty_for_all_11_seats',
    'result', case when jsonb_array_length(diffs) = 0 and seats_b = 11 and seats_a = 11 and seat_err = 0 then 'PASS' else 'FAIL' end,
    'got', jsonb_build_object('differences', jsonb_array_length(diffs), 'seats_before', seats_b, 'seats_after', seats_a, 'seat_errors', seat_err));
  t := t || jsonb_build_object('test', 'executive_with_extra_home_overseer_row_is_locked',
    'result', case when ex->>'control:lock_applies' = 'false' and ex->>'extra_row:lock_applies' = 'true' and ex->>'extra_row:residents_visible' = '0' and ex->>'extra_row:invoices_visible' = '0' and ex->>'extra_row:rooms_visible' = '0' then 'PASS' else 'FAIL' end,
    'got', ex);
  select count(*) filter (where e->>'result' = 'PASS'), count(*) filter (where e->>'result' = 'FAIL') into npass, nfail from jsonb_array_elements(t) e;
  rep := jsonb_build_object(
    'summary', format('%s PASS, %s FAIL', npass, nfail),
    'tests', t,
    'guard', (select string_agg(v, E'\\n' order by ord) from guardlog),
    'log', (select jsonb_agg(jsonb_build_object('k', k, 'v', v, 'at', at) order by at) from dr_log),
    'differences_non_overseer', diffs,
    'keys_only_after', coalesce((select jsonb_agg(a.seat || ':' || k) from dr_result a cross join lateral jsonb_object_keys(a.checks) k
       join dr_result b on b.seat = a.seat and b.phase = 'before' where a.phase = 'after' and not (b.checks ? k)), '[]'::jsonb),
    'checks_per_seat', (select jsonb_object_agg(seat, (select count(*) from jsonb_object_keys(checks))) from dr_result where phase = 'after'),
    'mar', (select checks from dr_result where phase = 'mar'),
    'overseer', ov,
    'executive_extra_row', ex);
  execute format($f$prepare zz_lfc_report as select %L::jsonb as report_from_inside_tx,
    txid_current_if_assigned() as open_txid_after_rollback,
    (select max(version) from supabase_migrations.schema_migrations) as ledger_max_after,
    (select count(*) from supabase_migrations.schema_migrations where version like '20261203%%') as ledger_rows_20261203,
    (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'overseer%%' or proname like 'walkthrough%%')) as overseer_functions_after,
    (select count(*) from pg_policies where policyname ilike '%%overseer%%') as overseer_policies_after,
    (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname in ('overseer_portal_settings','walkthrough','medication_audit')) as new_tables_after,
    (select count(*) from auth.users where id = '00000000-dead-4bee-8f00-202612030001') as made_up_login_after,
    (select count(*) from public.functional_assignment where public.normalize_role(assigned_role) = 'home_overseer') as home_overseer_rows_after$f$, rep::text);
end $rep$;
""")
open(D + "/10b_lock_fail_closed_after.sql", "w", newline="\n").write("\n".join(out) + "\n")
