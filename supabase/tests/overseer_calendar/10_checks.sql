-- Checks run AFTER the migration. Every call goes in as the real 'authenticated' role with that login's id, like PostgREST.
create function t.as_user(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb; v_state text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('role', case when p_uid is null then 'anon' else 'authenticated' end, true);
  begin
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    v := jsonb_build_object('sqlstate', v_state, 'message', sqlerrm);
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
create function t.ok(p_name text, p_pass boolean, p_detail text default null) returns void language sql as $$
  insert into t.out (name, pass, detail) values (p_name, coalesce(p_pass, false), p_detail) $$;

do $$
declare
  O1 uuid := '00000000-0000-0000-0000-0000000000a1'; O2 uuid := '00000000-0000-0000-0000-0000000000a2';
  O3 uuid := '00000000-0000-0000-0000-0000000000a3'; L1 uuid := '00000000-0000-0000-0000-0000000000b1';
  L2 uuid := '00000000-0000-0000-0000-0000000000b2'; C1 uuid := '00000000-0000-0000-0000-0000000000c1';
  C2 uuid := '00000000-0000-0000-0000-0000000000c2';
  F12 uuid := '00000000-0000-0000-0000-000000000f12'; F21 uuid := '00000000-0000-0000-0000-000000000f21';
  F16 uuid := '00000000-0000-0000-0000-000000000f16';
  SALLY uuid := '00000000-0000-0000-0000-0000000005a1'; BOB uuid := '00000000-0000-0000-0000-0000000005b2';
  d date := public.calendar__today();
  ws date := public.overseer__week_start(public.calendar__today());
  v jsonb; v2 jsonb; e1 uuid; e2 uuid; n int; s text; note1 uuid; note2 uuid; tk uuid;
  q_start text; q_end text;
begin
  -- 0. overseer__role() changed shape only: same answer as before, for every login
  select count(*) into n from t.before b where b.role is distinct from public.overseer__role_of(b.uid);
  perform t.ok('overseer__role_of gives the same answer as the old overseer__role(), every login', n = 0, n || ' differ');
  select count(*) into n from t.before b where b.role is distinct from t.role_now(b.uid);
  perform t.ok('overseer__role() unchanged for every login', n = 0, n || ' differ');
  perform t.ok('nobody signed in: no role', public.overseer__role_of(null) is null);

  -- seed CRM records the calendar must READ (dated relative to today)
  insert into public.walkthrough (id, facility_id, overseer_id, week_start, status, arrival_at, departure_at, submitted_at)
  values ('00000000-0000-0000-0000-00000000aa01', F12, O1, ws, 'submitted', (d + time '09:00') at time zone 'America/Los_Angeles',
          (d + time '10:15') at time zone 'America/Los_Angeles', now());
  insert into public.walkthrough_visit (walkthrough_id, overseer_id, facility_id, arrival_at, departure_at, actual_minutes, allowed_minutes, over, arrival_location_result)
  values ('00000000-0000-0000-0000-00000000aa01', O1, F12, (d + time '09:00') at time zone 'America/Los_Angeles',
          (d + time '10:15') at time zone 'America/Los_Angeles', 75, 90, false, 'saved');
  insert into public.walkthrough (facility_id, overseer_id, week_start, status, arrival_at, is_practice)
  values ('00000000-0000-0000-0000-0000000000f9', O1, ws, 'submitted', now(), true);   -- practice: never shown
  insert into public.task (title, due_date, priority, source, task_type, assigned_to, status, facility_id)
  values ('Change filter', d, 'normal', 'auto', 'overseer_filter_change', O1, 'pending', F12),
         ('Old one', d - 3, 'normal', 'manual', 'task', O1, 'pending', F12);
  insert into public.resident_transportation (resident_id, appointment_date, appointment_time, destination, status)
  values (SALLY, d + 1, '10:00', 'Dr. Lee', 'scheduled'), (BOB, d + 1, '11:00', 'Dr. Kim', 'scheduled');
  insert into public.facility_licensing_visit (facility_id, visit_date, visit_agency, cited) values (F12, d, 'licensing', false);
  insert into public.holidays values (d + 2, 'Test Day');
  insert into public.staff (id, contact_email) values ('00000000-0000-0000-0000-0000000057a1', 'Kris@x.test');
  insert into public.time_off (staff_id, starts_on, ends_on, status) values ('00000000-0000-0000-0000-0000000057a1', d + 3, d + 4, 'approved');
  insert into public.duty_done values ('mar_check', F16, ws);

  q_start := quote_literal(to_char((d + time '13:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  q_end   := quote_literal(to_char((d + time '14:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));

  -- 1. locked down
  perform t.ok('anon cannot read', (t.as_user(null, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d, O1)))->>'sqlstate' = '42501');
  perform t.ok('authenticated cannot select calendar_entry directly',
               (t.as_user(O1, 'select to_jsonb(count(*)) from public.calendar_entry'))->>'sqlstate' = '42501');
  perform t.ok('authenticated cannot insert calendar_share directly',
               (t.as_user(O1, format('insert into public.calendar_share values (%L, %L) returning to_jsonb(1)', O1, O2)))->>'sqlstate' = '42501');
  perform t.ok('authenticated cannot call internal helper calendar__relation',
               (t.as_user(O1, format('select to_jsonb(public.calendar__relation(%L))', O2)))->>'sqlstate' = '42501');
  perform t.ok('authenticated cannot call overseer__role_of',
               (t.as_user(O1, format('select to_jsonb(public.overseer__role_of(%L))', O2)))->>'sqlstate' = '42501');
  select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'calendar%' and p.prosecdef
     and (has_function_privilege('anon', p.oid, 'execute') or array_to_string(p.proconfig, ',') !~ 'search_path=public, pg_temp');
  perform t.ok('every definer calendar function: no anon execute, search_path public, pg_temp', n = 0, n || ' bad');
  perform t.ok('tables have RLS on', (select bool_and(relrowsecurity) from pg_class where relname in ('calendar_entry','calendar_entry_person','calendar_share')));
  perform t.ok('switch seeded off', (select value #>> '{}' from public.overseer_rule where key = 'page_open.calendar') = 'false');

  -- 2. who may use it
  perform t.ok('caregiver refused', (t.as_user(C1, 'select public.calendar_people()'))->>'sqlstate' = '42501');
  perform t.ok('accounting manager refused', (t.as_user(C2, 'select public.calendar_people()'))->>'sqlstate' = '42501');
  perform t.ok('inactive overseer refused', (t.as_user(O3, 'select public.calendar_people()'))->>'sqlstate' = '42501');
  v := t.as_user(O1, 'select public.calendar_people()');
  perform t.ok('overseer sees only herself before sharing', jsonb_array_length(v->'people') = 1 and v->'people'->0->>'user_id' = O1::text, v::text);
  perform t.ok('her homes are 12 and 16 (practice listed, inactive not)',
               (select array_agg(x->>'home_number' order by x->>'home_number') from jsonb_array_elements(v->'people'->0->'homes') x) = array['12','16','99'], v::text);
  v := t.as_user(L1, 'select public.calendar_people()');
  perform t.ok('leadership sees self + the active overseers',
               (select count(*) from jsonb_array_elements(v->'people') x) = 3
               and exists (select 1 from jsonb_array_elements(v->'people') x where x->>'user_id' = O2::text and x->>'relation' = 'leadership'), v::text);
  perform t.ok('overseer cannot read another overseer',
               (t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d, O2)))->>'sqlstate' = '42501');
  perform t.ok('overseer cannot read leadership',
               (t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d, L1)))->>'sqlstate' = '42501');
  perform t.ok('range over two months refused',
               (t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d + 90, O1)))->>'code' = 'invalid_range');

  -- 3. her own activities
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, %L, %L, %s, %s, %L)', 'resident_visit', 'Visit Sally', F12, SALLY, q_start, q_end, 'Check in on her'));
  perform t.ok('overseer adds a resident visit at her home', (v->>'ok')::boolean and v->>'resident_name' = 'Sally Brown', v::text);
  e1 := (v->>'entry_id')::uuid;
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, %L, %L, %s, %s, null)', 'resident_visit', 'Visit Bob', F21, BOB, q_start, q_end));
  perform t.ok('refused: a home that is not hers', v->>'code' = 'invalid_home', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, %L, %L, %s, %s, null)', 'resident_visit', 'Visit Bob', F12, BOB, q_start, q_end));
  perform t.ok('refused: a resident who lives elsewhere', v->>'code' = 'invalid_resident', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, null, null, %s, %s, null)', 'resident_visit', 'Visit', q_start, q_end));
  perform t.ok('refused: resident visit with no resident', v->>'code' = 'invalid_resident', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, null, null, %s, %s, null, array[%L]::uuid[])', 'meeting', 'Sync', q_start, q_end, O2));
  perform t.ok('refused: overseer putting it on someone else', v->>'code' = 'invalid_people', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, null, null, %s, %s, null, null, true)', 'meeting', 'Sync', q_start, q_end));
  perform t.ok('refused: overseer making queue tasks', v->>'code' = 'not_allowed', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, null, null, %s, %s, null)', 'meeting', 'Sync', q_end, q_start));
  perform t.ok('refused: end before start', v->>'code' = 'invalid_time', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, null, null, %s, %s, null)', 'dancing', 'Sync', q_start, q_end));
  perform t.ok('refused: unknown kind', v->>'code' = 'invalid_kind', v::text);

  -- check in / out, follow-up, note link
  v := t.as_user(O1, format('select public.calendar_entry_check(%L, %L, %L, 38.5, -121.4, 12)', e1, 'out', 'saved'));
  perform t.ok('check out before check in refused', v->>'code' = 'not_checked_in', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_check(%L, %L, %L, 38.5, -121.4, 12)', e1, 'in', 'saved'));
  perform t.ok('check in saves', (v->>'ok')::boolean and v->>'already' is null, v::text);
  v := t.as_user(O1, format('select public.calendar_entry_check(%L, %L, %L)', e1, 'in', 'location_off'));
  perform t.ok('second check in is a no-op', (v->>'already')::boolean, v::text);
  perform t.ok('location kept from first check in', (select check_in_lat = 38.5 and check_in_result = 'saved' from public.calendar_entry where id = e1));
  v := t.as_user(O1, format('select public.calendar_entry_check(%L, %L, %L)', e1, 'out', 'location_off'));
  perform t.ok('check out with location off', (v->>'ok')::boolean and (select check_out_lat is null and check_out_result = 'location_off' from public.calendar_entry where id = e1), v::text);
  v := t.as_user(O1, format('select public.calendar_entry_check(%L, %L, %L)', e1, 'in', 'saved'));
  perform t.ok('saved location needs coordinates', v->>'code' = 'invalid_value', v::text);
  v := t.as_user(O2, format('select public.calendar_entry_check(%L, %L, %L)', e1, 'in', 'location_off'));
  perform t.ok('someone else cannot check in on her entry', v->>'code' = 'not_found', v::text);

  v := t.as_user(O1, format('select public.calendar_entry_save(null, %L, %L, null, null, %L::timestamptz, %L::timestamptz, null)', 'admin_work', 'Paperwork',
                            ((d + 1) + time '09:00') at time zone 'America/Los_Angeles', ((d + 1) + time '10:00') at time zone 'America/Los_Angeles'));
  perform t.ok('overseer adds an activity for tomorrow', (v->>'ok')::boolean, v::text);
  v2 := t.as_user(O1, format('select public.calendar_entry_check(%L, %L, %L)', v->>'entry_id', 'in', 'location_off'));
  perform t.ok('check in refused on a day that is not today', v2->>'code' = 'not_today', v2::text);
  perform t.ok('tomorrow''s activity was not checked in', (select checked_in_at is null from public.calendar_entry where id = (v->>'entry_id')::uuid));

  v := t.as_user(O1, format('select public.calendar_entry_followup(%L, %L, %L)', e1, d + 2, 'Ask about her new shoes'));
  perform t.ok('follow-up makes a real task', (v->>'ok')::boolean, v::text);
  tk := (v->>'task_id')::uuid;
  perform t.ok('follow-up task is hers, typed, linked, due on the date',
               exists (select 1 from public.task where id = tk and assigned_to = O1 and reviewer_id = O1 and task_type = 'calendar_followup'
                        and source_entity_type = 'calendar_entry' and source_entity_id = e1 and due_date = d + 2 and resident_id = SALLY
                        and facility_id = F12 and status = 'pending' and title = 'Follow-up: Ask about her new shoes'));
  perform t.ok('follow-up wrote a task_event', exists (select 1 from public.task_event where task_id = tk and event = 'created'));
  v := t.as_user(O1, format('select public.calendar_entry_followup(%L, %L, %L)', e1, d + 2, 'again'));
  perform t.ok('second follow-up returns the first', (v->>'already')::boolean and v->>'task_id' = tk::text
               and (select count(*) from public.task where task_type = 'calendar_followup') = 1, v::text);
  v := t.as_user(O1, format('select public.calendar_entry_followup(%L, %L, %L)', e1, d - 1, 'past'));
  perform t.ok('follow-up date in the past refused (after one exists: returns existing)', (v->>'already')::boolean, v::text);

  insert into public.resident_note (resident_id, author_user_id, body) values (SALLY, O1, 'Visited') returning id into note1;
  insert into public.resident_note (resident_id, author_user_id, body) values (SALLY, O2, 'Someone else') returning id into note2;
  v := t.as_user(O1, format('select public.calendar_entry_link_note(%L, %L)', e1, note2));
  perform t.ok('cannot link a note written by someone else', v->>'code' = 'not_linked', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_link_note(%L, %L)', e1, note1));
  perform t.ok('links her own new note on that resident', (v->>'ok')::boolean and (select resident_note_id = note1 from public.calendar_entry where id = e1), v::text);

  -- 4. leadership adds a meeting to two overseers, with queue tasks
  v := t.as_user(L1, format('select public.calendar_entry_save(null, %L, %L, %L, null, %s, %s, %L, array[%L, %L]::uuid[], true)',
                            'meeting', 'Monthly overseer meeting', F12, q_start, q_end, 'Bring reports', O1, O2));
  perform t.ok('leadership adds a meeting for two overseers', (v->>'ok')::boolean and (v->>'tasks_created')::int = 2, v::text);
  e2 := (v->>'entry_id')::uuid;
  perform t.ok('queue tasks: one each, due that day, type calendar_entry',
               (select count(*) from public.task where task_type = 'calendar_entry' and source_entity_id = e2 and due_date = d and status = 'pending'
                  and assigned_to in (O1, O2)) = 2);
  v := t.as_user(L2, format('select public.calendar_entry_save(null, %L, %L, null, null, %s, %s, null, array[%L]::uuid[])', 'meeting', 'X', q_start, q_end, C1));
  perform t.ok('leadership cannot put it on a non-overseer', v->>'code' = 'invalid_people', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_save(%L, %L, %L, null, null, %s, %s, null)', e2, 'meeting', 'Changed', q_start, q_end));
  perform t.ok('overseer cannot edit a Leadership entry', v->>'code' = 'not_allowed', v::text);
  v := t.as_user(O1, format('select public.calendar_entry_cancel(%L, %L)', e2, 'no'));
  perform t.ok('overseer cannot remove a Leadership entry', v->>'code' = 'not_allowed', v::text);
  v := t.as_user(L2, format('select public.calendar_entry_save(%L, %L, %L, %L, null, %s, %s, null, array[%L, %L]::uuid[])', e2, 'meeting', 'Moved meeting', F12,
                            quote_literal(to_char(((d + 1) + time '13:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
                            quote_literal(to_char(((d + 1) + time '14:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), O1, O2));
  perform t.ok('another leadership seat may move it; queue tasks follow the day', (v->>'ok')::boolean
               and (select count(*) from public.task where task_type = 'calendar_entry' and source_entity_id = e2 and due_date = d + 1) = 2, v::text);

  -- 5. reading
  v := t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', ws, ws + 6, O1));
  perform t.ok('her read works', (v->>'ok')::boolean, left(v::text, 300));
  select string_agg(distinct x->>'source', ',' order by x->>'source') into s from jsonb_array_elements(v->'items') x;
  perform t.ok('her week holds every source she may see', s ~ 'appointment' and s ~ 'birthday' and s ~ 'duty' and s ~ 'entry' and s ~ 'holiday'
               and s ~ 'task' and s ~ 'time_off' and s ~ 'walkthrough' and s !~ 'licensing', s);
  perform t.ok('walkthrough visit shows real times and minutes',
               exists (select 1 from jsonb_array_elements(v->'items') x where x->>'source' = 'walkthrough' and (x->>'minutes')::int = 75 and x->'home'->>'home_number' = '12'));
  perform t.ok('practice walkthrough never shown',
               (select count(*) from jsonb_array_elements(v->'items') x where x->>'source' = 'walkthrough') = 1);
  perform t.ok('only appointments at her homes (Sally yes, Bob no)',
               (select count(*) from jsonb_array_elements(v->'items') x where x->>'source' = 'appointment') = 1
               and exists (select 1 from jsonb_array_elements(v->'items') x where x->>'source' = 'appointment' and x->>'resident_name' = 'Sally Brown' and x->>'time' = '10:00'));
  perform t.ok('done MAR check at #16 shows done, #12 shows open; scorecards off',
               exists (select 1 from jsonb_array_elements(v->'items') x where x->>'kind' = 'mar_check' and x->'home'->>'home_number' = '16' and x->>'state' = 'done')
               and exists (select 1 from jsonb_array_elements(v->'items') x where x->>'kind' = 'mar_check' and x->'home'->>'home_number' = '12' and x->>'state' <> 'done')
               and not exists (select 1 from jsonb_array_elements(v->'items') x where x->>'kind' = 'scorecard')
               and not exists (select 1 from jsonb_array_elements(v->'items') x where x->>'source' = 'duty' and x->'home'->>'home_number' = '99'));
  perform t.ok('all three of her entries (visit, paperwork, the meeting) show', (select count(*) from jsonb_array_elements(v->'items') x where x->>'source' = 'entry') = 3);
  perform t.ok('meeting is marked Leadership and she cannot change it',
               exists (select 1 from jsonb_array_elements(v->'items') x where x->>'entry_id' = e2::text and (x->>'added_by_leadership')::boolean
                         and not (x->>'can_change')::boolean and x->>'added_by_name' = 'Ex Director'));
  perform t.ok('her visit carries follow-up, note and check-in',
               exists (select 1 from jsonb_array_elements(v->'items') x where x->>'entry_id' = e1::text and x->'followup'->>'task_id' = tk::text
                         and x->>'resident_note_id' = note1::text and x->>'checked_in_at' is not null and (x->>'can_change')::boolean));
  perform t.ok('overdue count is on her person row', (v->'people'->0->>'overdue_tasks')::int = 1, (v->'people')::text);

  v := t.as_user(L1, format('select public.calendar_read(%L, %L, array[%L, %L]::uuid[])', ws, ws + 6, O1, O2));
  perform t.ok('leadership reads two overseers side by side', (v->>'ok')::boolean and jsonb_array_length(v->'people') = 2, left(v::text, 300));
  perform t.ok('leadership sees the licensing visit', exists (select 1 from jsonb_array_elements(v->'items') x where x->>'source' = 'licensing_visit'));
  perform t.ok('Bob''s appointment shows under Dia', exists (select 1 from jsonb_array_elements(v->'items') x where x->>'source' = 'appointment'
               and x->>'user_id' = O2::text and x->>'resident_name' = 'Bob Green'));

  -- 6. sharing
  v := t.as_user(O2, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', ws, ws + 6, O1));
  perform t.ok('Dia cannot read Kris before Kris shares', v->>'sqlstate' = '42501', v::text);
  v := t.as_user(O1, format('select public.calendar_share_set(%L, true)', L1));
  perform t.ok('cannot share with a non-overseer', v->>'code' = 'invalid_viewer', v::text);
  v := t.as_user(O1, format('select public.calendar_share_set(%L, true)', O3));
  perform t.ok('sharing with an inactive overseer refused', v->>'code' = 'invalid_viewer', v::text);
  v := t.as_user(O1, format('select public.calendar_share_set(%L, true)', O2));
  perform t.ok('Kris shares with Dia', (v->>'ok')::boolean, v::text);
  v := t.as_user(O2, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', ws, ws + 6, O1));
  perform t.ok('Dia can now read Kris', (v->>'ok')::boolean and v->'people'->0->>'relation' = 'shared', left(v::text, 300));
  select string_agg(distinct x->>'source', ',' order by x->>'source') into s from jsonb_array_elements(v->'items') x where x->>'user_id' = O1::text;
  perform t.ok('shared view: no tasks, appointments, birthdays or licensing', s !~ 'task' and s !~ 'appointment' and s !~ 'birthday' and s !~ 'licensing', s);
  perform t.ok('shared view: Sally''s name, note and follow-up hidden (not Dia''s resident)',
               exists (select 1 from jsonb_array_elements(v->'items') x where x->>'entry_id' = e1::text and x->>'resident_name' is null
                         and x->>'resident_id' is null and x->>'notes' is null and x->>'resident_note_id' is null and x->'followup' = 'null'::jsonb));
  perform t.ok('shared view: overdue count hidden', v->'people'->0->'overdue_tasks' = 'null'::jsonb, (v->'people')::text);
  v := t.as_user(O1, format('select public.calendar_share_set(%L, false)', O2));
  perform t.ok('turning sharing off removes it', (t.as_user(O2, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', ws, ws, O1)))->>'sqlstate' = '42501');

  -- 7. cancel
  v := t.as_user(L1, format('select public.calendar_entry_cancel(%L, %L)', e2, 'Rescheduled'));
  perform t.ok('leadership removes the meeting; both queue tasks cancelled', (v->>'tasks_cancelled')::int = 2, v::text);
  perform t.ok('entry kept (cancelled, never deleted)', exists (select 1 from public.calendar_entry where id = e2 and cancelled_at is not null));
  v := t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', ws, ws + 6, O1));
  perform t.ok('cancelled entry no longer on her calendar', not exists (select 1 from jsonb_array_elements(v->'items') x where x->>'entry_id' = e2::text));
  v := t.as_user(O1, format('select public.calendar_entry_cancel(%L, null)', e1));
  perform t.ok('she removes her own visit; her follow-up task stays open',
               (v->>'ok')::boolean and exists (select 1 from public.task where id = tk and status = 'pending'), v::text);
  -- 8. the resident picker
  v := t.as_user(O1, format('select public.calendar_home_residents(%L)', F12));
  perform t.ok('her home lists Sally', (v->>'ok')::boolean and v->'residents' @> jsonb_build_array(jsonb_build_object('id', SALLY, 'name', 'Sally Brown'))
               and jsonb_array_length(v->'residents') = 1, v::text);
  v := t.as_user(O1, format('select public.calendar_home_residents(%L)', F21));
  perform t.ok('another overseer''s home is refused', v->>'code' = 'invalid_home', v::text);
  v := t.as_user(L1, format('select public.calendar_home_residents(%L)', F21));
  perform t.ok('leadership may list any home (Bob)', v->'residents'->0->>'name' = 'Bob Green', v::text);
  perform t.ok('caregiver refused the resident list', (t.as_user(C1, format('select public.calendar_home_residents(%L)', F12)))->>'sqlstate' = '42501');
  perform t.ok('anon refused the resident list', (t.as_user(null, format('select public.calendar_home_residents(%L)', F12)))->>'sqlstate' = '42501');
end $$;
