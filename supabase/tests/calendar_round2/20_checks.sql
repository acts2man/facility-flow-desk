-- Round-2 checks (locations, Doctor's appointment, Other reason, invites, task plans). Run AFTER both migrations and
-- after the round-1 checks (10_checks.sql), which keep passing against the new functions.
do $$
declare
  O1 uuid := '00000000-0000-0000-0000-0000000000a1'; O2 uuid := '00000000-0000-0000-0000-0000000000a2';
  O3 uuid := '00000000-0000-0000-0000-0000000000a3'; L1 uuid := '00000000-0000-0000-0000-0000000000b1';
  L2 uuid := '00000000-0000-0000-0000-0000000000b2'; C1 uuid := '00000000-0000-0000-0000-0000000000c1';
  F12 uuid := '00000000-0000-0000-0000-000000000f12'; F21 uuid := '00000000-0000-0000-0000-000000000f21';
  SALLY uuid := '00000000-0000-0000-0000-0000000005a1';
  d date := public.calendar__today();
  v jsonb; e1 uuid; e2 uuid; e3 uuid; tk uuid; tk2 uuid; n int; it jsonb;
  qs text; qe text; qs2 text; qe2 text;
  sv text := 'select public.calendar_entry_save(p_id => %L, p_kind => %L, p_title => %L, p_facility_id => %L, p_resident_id => %L,'
          || ' p_starts_at => %s, p_ends_at => %s, p_notes => %L, p_people => %L, p_add_tasks => %L, p_location_type => %L,'
          || ' p_location_name => %L, p_location_address => %L, p_location_facility_id => %L, p_other_reason => %L, p_invites => %L)';
begin
  -- addresses and a doctor on the round-1 seed rows
  update public.facility set address = '1 Oak St' where home_number = '12';
  update public.facility set address = '16 Elm St' where home_number = '16';
  update public.facility set address = '21 Pine St' where home_number = '21';
  update public.resident set current_pcp_name = 'Dr. Lee', pcp_address = '5 Clinic Way' where first_name = 'Sally';
  qs := quote_literal(to_char((d + 3 + time '14:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  qe := quote_literal(to_char((d + 3 + time '15:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  qs2 := quote_literal(to_char((d + time '16:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  qe2 := quote_literal(to_char((d + time '17:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));

  -- 0. shape
  select count(*) into n from pg_proc where proname = 'calendar_entry_save' and pronamespace = 'public'::regnamespace;
  perform t.ok('one calendar_entry_save (old signature dropped)', n = 1, n::text);
  perform t.ok('existing people rows are accepted', not exists (select 1 from public.calendar_entry_person where response <> 'accepted'));
  perform t.ok('calendar_task_plan: no client privileges',
    not has_table_privilege('authenticated', 'public.calendar_task_plan', 'select') and not has_table_privilege('anon', 'public.calendar_task_plan', 'select'));
  perform t.ok('anon cannot run the new functions',
    not has_function_privilege('anon', 'public.calendar_entry_respond(uuid, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.calendar_task_plan_set(uuid, date)', 'execute')
    and not has_function_privilege('anon', 'public.calendar_places(text, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.calendar_invitable()', 'execute')
    and not has_function_privilege('authenticated', 'public.calendar__invitable(uuid)', 'execute'));

  -- 1. kinds and Other reason
  v := t.as_user(O1, format(sv, null, 'other', 'Pick up supplies', null, null, qs, qe, null, null, false, null, null, null, null, null, null));
  perform t.ok('"Other" without a reason is refused', v->>'code' = 'invalid_other_reason', v::text);
  v := t.as_user(O1, format(sv, null, 'other', 'Pick up supplies', null, null, qs, qe, null, null, false, null, null, null, null, 'Costco run', null));
  perform t.ok('"Other" with a reason saves it', (v->>'ok')::boolean
    and (select other_reason from public.calendar_entry where id = (v->>'entry_id')::uuid) = 'Costco run', v::text);
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, null, null, null, null, 'ignored', null));
  perform t.ok('a reason on another kind is not kept', (select other_reason from public.calendar_entry where id = (v->>'entry_id')::uuid) is null, v::text);
  v := t.as_user(O1, format(sv, null, 'doctor_appointment', 'Sally to Dr. Lee', F12, SALLY, qs, qe, null, null, false,
                            'doctor_office', 'Dr. Lee', '5 Clinic Way', null, null, null));
  perform t.ok('Doctor''s appointment saves with a doctor''s-office location', (v->>'ok')::boolean
    and exists (select 1 from public.calendar_entry where id = (v->>'entry_id')::uuid and kind = 'doctor_appointment'
                and location_type = 'doctor_office' and location_name = 'Dr. Lee' and location_address = '5 Clinic Way'), v::text);
  e1 := (v->>'entry_id')::uuid;

  -- 2. locations
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, 'spaceship', 'X', null, null, null, null));
  perform t.ok('unknown place type refused', v->>'code' = 'invalid_location', v::text);
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, 'hospital', null, null, null, null, null));
  perform t.ok('a place with no name or address refused', v->>'code' = 'invalid_location', v::text);
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, 'hospital', 'X', null, F21, null, null));
  perform t.ok('a home id on a hospital refused', v->>'code' = 'invalid_location', v::text);
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, 'care_home', null, null, F21, null, null));
  perform t.ok('a care home picked from the list fills its name and address',
    exists (select 1 from public.calendar_entry where id = (v->>'entry_id')::uuid and location_facility_id = F21
            and location_name = 'Home #21 Pine' and location_address = '21 Pine St'), v::text);
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, null, 'Leftover', 'addr', null, null, null));
  perform t.ok('no place type: no place kept', exists (select 1 from public.calendar_entry where id = (v->>'entry_id')::uuid
    and location_name is null and location_address is null), v::text);

  -- 3. invites: who may be asked
  v := t.as_user(O1, 'select public.calendar_invitable()');
  perform t.ok('invitable: overseers and Leadership, not me, not caregivers, not inactive',
    (select count(*) from jsonb_array_elements(v->'people') x where x->>'user_id' in (O2::text, L1::text, L2::text)) = 3
    and not exists (select 1 from jsonb_array_elements(v->'people') x where x->>'user_id' in (O1::text, O3::text, C1::text)), v::text);
  perform t.ok('caregiver cannot list invitable people', (t.as_user(C1, 'select public.calendar_invitable()'))->>'sqlstate' = '42501');
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, null, null, null, null, null, array[C1]::uuid[]));
  perform t.ok('inviting a caregiver refused', v->>'code' = 'invalid_invites', v::text);
  v := t.as_user(O1, format(sv, null, 'meeting', 'Talk', null, null, qs, qe, null, null, false, null, null, null, null, null, array[O3]::uuid[]));
  perform t.ok('inviting an inactive login refused', v->>'code' = 'invalid_invites', v::text);

  -- 4. invites: request, task, read
  v := t.as_user(O1, format(sv, e1, 'doctor_appointment', 'Sally to Dr. Lee', F12, SALLY, qs, qe, 'Bring the med list', null, false,
                            'doctor_office', 'Dr. Lee', '5 Clinic Way', null, null, array[L1, O2, O1]::uuid[]));
  perform t.ok('she asks Leadership and another overseer (herself ignored)', (v->>'ok')::boolean and (v->>'invited')::int = 2, v::text);
  select invite_task_id into tk from public.calendar_entry_person where entry_id = e1 and user_id = L1;
  perform t.ok('each invitee gets a calendar_invite task, no resident on it, due within 2 days',
    exists (select 1 from public.task where id = tk and assigned_to = L1 and reviewer_id = L1 and task_type = 'calendar_invite'
            and resident_id is null and status = 'pending' and due_date = least(d + 3, d + 2) and title = 'Calendar request from Kris Overseer'));
  v := t.as_user(L1, 'select public.calendar_people()');
  perform t.ok('the request shows in Leadership''s waiting list', jsonb_array_length(v->'requests') = 1
    and v->'requests'->0->>'from_name' = 'Kris Overseer', v::text);
  v := t.as_user(L1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d + 7, L1));
  select x into it from jsonb_array_elements(v->'items') x where x->>'entry_id' = e1::text;
  perform t.ok('on his calendar as a request he can answer, not check in to',
    it->>'my_response' = 'invited' and (it->>'can_respond')::boolean and not (it->>'can_check_in')::boolean
    and it->'location'->>'name' = 'Dr. Lee', coalesce(it::text, v::text));
  perform t.ok('the invite task is not listed twice',
    not exists (select 1 from jsonb_array_elements(v->'items') x where x->>'task_id' = tk::text));
  v := t.as_user(O2, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d + 7, O2));
  select x into it from jsonb_array_elements(v->'items') x where x->>'entry_id' = e1::text;
  perform t.ok('an invited overseer from another home sees time, place and title, never the resident or notes',
    it is not null and it->>'resident_name' is null and it->>'resident_id' is null and it->>'notes' is null
    and it->'location'->>'address' = '5 Clinic Way', coalesce(it::text, v::text));
  v := t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d + 7, O1));
  select x into it from jsonb_array_elements(v->'items') x where x->>'entry_id' = e1::text;
  perform t.ok('the creator sees each person''s answer',
    (select count(*) from jsonb_array_elements(it->'people') p where p->>'response' = 'invited') = 2
    and it->>'resident_name' = 'Sally Brown', coalesce(it::text, v::text));
  v := t.as_user(L1, format(sv, e1, 'meeting', 'Hijack', null, null, qs, qe, null, null, false, null, null, null, null, null, null));
  perform t.ok('an invitee cannot change the entry', v->>'code' = 'not_allowed', v::text);
  v := t.as_user(L1, format('select public.calendar_entry_followup(%L, %L, %L)', e1, d + 4, 'x'));
  perform t.ok('no follow-up before accepting', v->>'code' = 'not_found', v::text);

  -- 5. answers
  v := t.as_user(L1, format('select public.calendar_entry_respond(%L, true)', e1));
  perform t.ok('Leadership accepts: the request task closes', (v->>'ok')::boolean
    and exists (select 1 from public.task where id = tk and status = 'approved' and review_note = 'Accepted on the calendar'), v::text);
  v := t.as_user(L1, 'select public.calendar_people()');
  perform t.ok('nothing left waiting', jsonb_array_length(v->'requests') = 0, v::text);
  v := t.as_user(O2, format('select public.calendar_entry_respond(%L, false)', e1));
  select invite_task_id into tk2 from public.calendar_entry_person where entry_id = e1 and user_id = O2;
  v := t.as_user(O2, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d, d + 7, O2));
  perform t.ok('a declined request leaves her calendar',
    not exists (select 1 from jsonb_array_elements(v->'items') x where x->>'entry_id' = e1::text)
    and exists (select 1 from public.task where id = tk2 and status = 'approved'), v::text);
  v := t.as_user(L2, format('select public.calendar_entry_respond(%L, true)', e1));
  perform t.ok('someone not asked cannot answer', v->>'code' = 'not_found', v::text);

  -- 6. changing the list
  v := t.as_user(O1, format(sv, e1, 'doctor_appointment', 'Sally to Dr. Lee', F12, SALLY, qs, qe, null, null, false,
                            'doctor_office', 'Dr. Lee', null, null, null, array[O2, L2]::uuid[]));
  perform t.ok('re-asking someone who declined and adding a new person: 2 requests, the one who accepted is taken off',
    (v->>'invited')::int = 2
    and (select response from public.calendar_entry_person where entry_id = e1 and user_id = L1) = 'removed'
    and (select response from public.calendar_entry_person where entry_id = e1 and user_id = O2) = 'invited'
    and (select invite_task_id from public.calendar_entry_person where entry_id = e1 and user_id = O2) <> tk2, v::text);
  select invite_task_id into tk2 from public.calendar_entry_person where entry_id = e1 and user_id = L2;
  v := t.as_user(O1, format(sv, e1, 'doctor_appointment', 'Sally to Dr. Lee', F12, SALLY, qs2, qe2, null, null, false,
                            'doctor_office', 'Dr. Lee', null, null, null, null));
  perform t.ok('moving the day moves an open request task (p_invites null keeps the list)',
    exists (select 1 from public.task where id = tk2 and due_date = d)
    and (select response from public.calendar_entry_person where entry_id = e1 and user_id = L2) = 'invited', v::text);
  v := t.as_user(O1, format(sv, e1, 'doctor_appointment', 'Sally to Dr. Lee', F12, SALLY, qs2, qe2, null, null, false,
                            'doctor_office', 'Dr. Lee', null, null, null, array[O2]::uuid[]));
  perform t.ok('taking someone off withdraws the request and cancels its task',
    exists (select 1 from public.task where id = tk2 and status = 'cancelled' and review_note = 'Calendar request withdrawn'), v::text);
  v := t.as_user(O2, format('select public.calendar_entry_respond(%L, true)', e1));
  v := t.as_user(O2, format('select public.calendar_entry_check(%L, %L, %L)', e1, 'in', 'location_off'));
  perform t.ok('accepted, on the day: she can check in', (v->>'ok')::boolean, v::text);
  v := t.as_user(L2, format('select public.calendar_entry_check(%L, %L, %L)', e1, 'in', 'location_off'));
  perform t.ok('a removed invitee cannot check in', v->>'code' = 'not_found', v::text);

  -- 7. Leadership "For" still adds straight to a calendar, and its queue tasks skip invitees
  v := t.as_user(L1, format(sv, null, 'meeting', 'Team huddle', null, null, qs, qe, null, array[O1]::uuid[], true,
                            null, null, null, null, null, array[O2]::uuid[]));
  e2 := (v->>'entry_id')::uuid;
  perform t.ok('Leadership: one queue task for the "For" overseer, one request for the invitee',
    (v->>'tasks_created')::int = 1 and (v->>'invited')::int = 1
    and (select response from public.calendar_entry_person where entry_id = e2 and user_id = O1) = 'accepted'
    and (select task_id from public.calendar_entry_person where entry_id = e2 and user_id = O2) is null, v::text);
  select invite_task_id into tk2 from public.calendar_entry_person where entry_id = e2 and user_id = O2;
  v := t.as_user(L1, format('select public.calendar_entry_cancel(%L, null)', e2));
  perform t.ok('removing the entry cancels the queue task and the open request', (v->>'tasks_cancelled')::int = 2
    and exists (select 1 from public.task where id = tk2 and status = 'cancelled'), v::text);
  v := t.as_user(O2, format('select public.calendar_entry_respond(%L, true)', e2));
  perform t.ok('a removed entry cannot be accepted', v->>'code' = 'cancelled', v::text);

  -- 8. move a task to another day
  select id into tk from public.task where title = 'Old one' and assigned_to = O1;
  v := t.as_user(O1, format('select public.calendar_task_plan_set(%L, %L)', tk, d + 1));
  perform t.ok('she plans her late task for tomorrow; due date unchanged', (v->>'ok')::boolean and (v->>'after_due')::boolean
    and (select due_date from public.task where id = tk) = d - 3, v::text);
  v := t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d - 5, d + 5, O1));
  select x into it from jsonb_array_elements(v->'items') x where x->>'task_id' = tk::text;
  perform t.ok('the calendar shows it on tomorrow, still late, with its due date',
    it->>'date' = (d + 1)::text and it->>'due_date' = (d - 3)::text and it->>'state' = 'late' and (it->>'can_plan')::boolean
    and (select count(*) from jsonb_array_elements(v->'items') x where x->>'task_id' = tk::text) = 1, coalesce(it::text, v::text));
  v := t.as_user(L1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d - 5, d + 5, O1));
  select x into it from jsonb_array_elements(v->'items') x where x->>'task_id' = tk::text;
  perform t.ok('Leadership sees her plan but cannot move it', it->>'date' = (d + 1)::text and not (it->>'can_plan')::boolean, coalesce(it::text, v::text));
  v := t.as_user(L1, format('select public.calendar_task_plan_set(%L, %L)', tk, d + 2));
  perform t.ok('nobody else moves her task', v->>'code' = 'not_yours', v::text);
  v := t.as_user(O1, format('select public.calendar_task_plan_set(%L, %L)', tk, d - 1));
  perform t.ok('a past day refused', v->>'code' = 'invalid_date', v::text);
  v := t.as_user(O1, format('select public.calendar_task_plan_set(%L, null)', tk));
  v := t.as_user(O1, format('select public.calendar_read(%L, %L, array[%L]::uuid[])', d - 5, d + 5, O1));
  perform t.ok('clearing it puts it back on its due date',
    (select x->>'date' from jsonb_array_elements(v->'items') x where x->>'task_id' = tk::text) = (d - 3)::text, v::text);
  update public.task set status = 'approved' where id = tk;
  v := t.as_user(O1, format('select public.calendar_task_plan_set(%L, %L)', tk, d + 1));
  perform t.ok('a closed task cannot be moved', v->>'code' = 'closed', v::text);
  perform t.ok('caregiver refused', (t.as_user(C1, format('select public.calendar_task_plan_set(%L, %L)', tk, d)))->>'sqlstate' = '42501');

  -- 9. suggested places
  insert into public.resident_transportation (resident_id, appointment_date, destination, destination_address, appointment_category, status)
  values (SALLY, d - 10, 'Mercy Hospital', '9 Hill Rd', 'medical', 'completed'), (SALLY, d - 9, 'Mercy Hospital', '9 Hill Rd', 'medical', 'completed'),
         (SALLY, d - 8, 'Lunch', '1 Food St', 'other', 'completed');
  v := t.as_user(O1, format('select public.calendar_places(%L, null)', 'care_home'));
  perform t.ok('care homes: hers first, practice left out, every active home offered with its address',
    v->'places'->0->>'mine' = 'true' and v->'places'->0->>'address' is not null
    and exists (select 1 from jsonb_array_elements(v->'places') x where x->>'facility_id' = F21::text and x->>'mine' = 'false')
    and not exists (select 1 from jsonb_array_elements(v->'places') x where x->>'name' ilike '%practice%')
    and not exists (select 1 from jsonb_array_elements(v->'places') x where x->>'name' ilike '%closed%'), v::text);
  v := t.as_user(O1, format('select public.calendar_places(%L, %L)', 'doctor_office', SALLY));
  perform t.ok('doctor''s office: her resident''s doctor, then places used before and ride destinations',
    v->'places'->0->>'source' = 'pcp' and v->'places'->0->>'address' = '5 Clinic Way'
    and exists (select 1 from jsonb_array_elements(v->'places') x where x->>'source' = 'rides' and x->>'name' = 'Mercy Hospital' and (x->>'uses')::int = 2)
    and not exists (select 1 from jsonb_array_elements(v->'places') x where x->>'name' = 'Lunch')
    and exists (select 1 from jsonb_array_elements(v->'places') x where x->>'source' = 'calendar' and x->>'name' = 'Dr. Lee'), v::text);
  v := t.as_user(O2, format('select public.calendar_places(%L, %L)', 'doctor_office', SALLY));
  perform t.ok('another home''s resident: no doctor offered',
    not exists (select 1 from jsonb_array_elements(v->'places') x where x->>'source' = 'pcp'), v::text);
  v := t.as_user(O1, format('select public.calendar_places(%L, null)', 'planet'));
  perform t.ok('unknown place type refused', v->>'code' = 'invalid_type', v::text);
  perform t.ok('caregiver refused the places list', (t.as_user(C1, format('select public.calendar_places(%L, null)', 'hospital')))->>'sqlstate' = '42501');
end $$;
