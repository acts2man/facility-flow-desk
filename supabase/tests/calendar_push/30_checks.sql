-- Calendar phone notifications (migration 20261224223500). Run after the round-1 and round-2 calendar migrations and checks.
-- Service-role functions are called as the table owner (the edge function uses the service role); everything a signed-in
-- person can call goes through t.as_user, as the real 'authenticated' role.
do $$
declare
  O1 uuid := '00000000-0000-0000-0000-0000000000a1'; O2 uuid := '00000000-0000-0000-0000-0000000000a2';
  O3 uuid := '00000000-0000-0000-0000-0000000000a3'; L1 uuid := '00000000-0000-0000-0000-0000000000b1';
  C1 uuid := '00000000-0000-0000-0000-0000000000c1';
  F12 uuid := '00000000-0000-0000-0000-000000000f12';
  SALLY uuid := '00000000-0000-0000-0000-0000000005a1';
  D date := date '2026-12-28';                   -- a Monday; every time below is Pacific
  E1 uuid := gen_random_uuid(); E2 uuid := gen_random_uuid(); E3 uuid := gen_random_uuid(); E4 uuid := gen_random_uuid();
  E5 uuid := gen_random_uuid(); E6 uuid := gen_random_uuid();
  P256 text := repeat('B', 87); AUTH text := repeat('a', 22);
  v jsonb; n int; r record; s1 uuid; ok boolean; k1 jsonb;
begin
  -- helper: Pacific wall-clock time on D (+ days)
  create temp table pt(label text primary key, at timestamptz) on commit drop;
  insert into pt values
    ('d-1 10:00', (D - 1 + time '10:00') at time zone 'America/Los_Angeles'),
    ('06:55', (D + time '06:55') at time zone 'America/Los_Angeles'),
    ('07:00', (D + time '07:00') at time zone 'America/Los_Angeles'),
    ('07:05', (D + time '07:05') at time zone 'America/Los_Angeles'),
    ('07:30', (D + time '07:30') at time zone 'America/Los_Angeles'),
    ('13:05', (D + time '13:05') at time zone 'America/Los_Angeles'),
    ('13:25', (D + time '13:25') at time zone 'America/Los_Angeles'),
    ('14:00', (D + time '14:00') at time zone 'America/Los_Angeles'),
    ('14:05', (D + time '14:05') at time zone 'America/Los_Angeles'),
    ('15:00', (D + time '15:00') at time zone 'America/Los_Angeles'),
    ('20:00', (D + time '20:00') at time zone 'America/Los_Angeles'),
    ('d+1 09:00', (D + 1 + time '09:00') at time zone 'America/Los_Angeles');

  -- 0. shape: tables closed, functions closed to the right roles
  perform t.ok('push tables: row security on',
    (select bool_and(relrowsecurity) from pg_class where oid in ('public.push_subscription'::regclass, 'public.calendar_push_sent'::regclass)));
  perform t.ok('push tables: no privilege for anon or authenticated',
    not has_table_privilege('authenticated', 'public.push_subscription', 'select,insert,update,delete')
    and not has_table_privilege('anon', 'public.push_subscription', 'select,insert,update,delete')
    and not has_table_privilege('authenticated', 'public.calendar_push_sent', 'select,insert,update,delete')
    and not has_table_privilege('anon', 'public.calendar_push_sent', 'select,insert,update,delete'));
  perform t.ok('anon cannot run the sign-up functions',
    not has_function_privilege('anon', 'public.push_status()', 'execute')
    and not has_function_privilege('anon', 'public.push_subscribe(text, text, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.push_unsubscribe(text)', 'execute'));
  perform t.ok('signed-in logins cannot run the sender''s functions',
    not has_function_privilege('authenticated', 'public.push_vapid_get()', 'execute')
    and not has_function_privilege('authenticated', 'public.push_vapid_init(text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.calendar_push_due(timestamptz, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.calendar_push_claim(uuid, uuid, text, timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.calendar_push_record(uuid, uuid, text, timestamptz, jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_devices_of(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.push__can_use(uuid)', 'execute'));
  perform t.ok('the service role can run the sender''s functions',
    has_function_privilege('service_role', 'public.calendar_push_due(timestamptz, integer)', 'execute')
    and has_function_privilege('service_role', 'public.push_vapid_init(text, text)', 'execute')
    and has_function_privilege('service_role', 'public.calendar_push_record(uuid, uuid, text, timestamptz, jsonb)', 'execute'));
  select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and p.proname in ('push_vapid_get','push_vapid_init','push__can_use','push_status','push_subscribe','push_unsubscribe',
                       'calendar_push_due','calendar_push_claim','calendar_push_record','push_devices_of')
     and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=public, pg_temp');
  perform t.ok('all 10 owner-rights functions end their search_path with pg_temp', n = 10, n::text);

  -- 1. the signing key
  v := t.as_user(O1, 'select public.push_status()');
  perform t.ok('push_status before any key: no key yet', (v->>'ok')::boolean and v->>'public_key' is null and (v->>'devices')::int = 0, v::text);
  k1 := public.push_vapid_init('PUBLIC-KEY-ONE-xxxxxxxxxxxxxxxxxxxx', '{"privateKey":"one-xxxxxxxxxxxxxxxx"}');
  v := public.push_vapid_init('PUBLIC-KEY-TWO-xxxxxxxxxxxxxxxxxxxx', '{"privateKey":"two-xxxxxxxxxxxxxxxx"}');
  perform t.ok('a second first-run keeps the first key pair', v->>'public' = 'PUBLIC-KEY-ONE-xxxxxxxxxxxxxxxxxxxx'
    and v->>'private' like '%one-%' and k1 = v, v::text);
  delete from vault.secrets where name = 'web_push_vapid_private';
  v := public.push_vapid_init('PUBLIC-KEY-THREE-xxxxxxxxxxxxxxxxxx', '{"privateKey":"three-xxxxxxxxxxxxxx"}');
  perform t.ok('half a pair is replaced by a whole matching pair', v->>'public' like 'PUBLIC-KEY-THREE%' and v->>'private' like '%three-%'
    and (select count(*) from vault.secrets where name like 'web_push_vapid_%') = 2, v::text);
  v := t.as_user(O1, 'select public.push_status()');
  perform t.ok('push_status hands a calendar user the PUBLIC key only', v->>'public_key' like 'PUBLIC-KEY-THREE%' and v::text not like '%three-%', v::text);
  v := t.as_user(L1, 'select public.push_status()');
  perform t.ok('Leadership can use it', (v->>'ok')::boolean, v::text);
  v := t.as_user(C1, 'select public.push_status()');
  perform t.ok('a caregiver is refused (42501)', v->>'sqlstate' = '42501', v::text);
  v := t.as_user(O3, 'select public.push_status()');
  perform t.ok('an inactive overseer is refused (42501)', v->>'sqlstate' = '42501', v::text);

  -- 2. signing a phone up
  v := t.as_user(C1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/c1', P256, AUTH));
  perform t.ok('a caregiver cannot sign a phone up', v->>'sqlstate' = '42501', v::text);
  v := t.as_user(O1, format('select public.push_subscribe(%L, %L, %L)', 'http://push.example/o1', P256, AUTH));
  perform t.ok('an address that is not https is refused', v->>'code' = 'invalid', v::text);
  v := t.as_user(O1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/o1', 'short', AUTH));
  perform t.ok('a key that is too short is refused', v->>'code' = 'invalid', v::text);
  v := t.as_user(O1, format('select public.push_subscribe(%L, %L, %L, %L)', 'https://push.example/o1', P256, AUTH, 'Android Chrome'));
  perform t.ok('an overseer signs her phone up', (v->>'ok')::boolean and (v->>'devices')::int = 1, v::text);
  v := t.as_user(O1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/o1', P256, AUTH));
  perform t.ok('the same phone again is one phone, not two', (v->>'devices')::int = 1, v::text);
  for i in 2..10 loop
    perform t.as_user(L1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/l1-' || i, P256, AUTH));
  end loop;
  v := t.as_user(L1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/l1-1', P256, AUTH));
  perform t.ok('the 10th phone is allowed', (v->>'devices')::int = 10, v::text);
  v := t.as_user(L1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/l1-11', P256, AUTH));
  perform t.ok('an 11th phone is refused', v->>'code' = 'too_many', v::text);
  v := t.as_user(O2, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/l1-10', P256, AUTH));
  perform t.ok('a shared phone signed up by someone else moves to them',
    (select user_id from public.push_subscription where endpoint = 'https://push.example/l1-10') = O2, v::text);
  v := t.as_user(O1, format('select public.push_unsubscribe(%L)', 'https://push.example/l1-9'));
  perform t.ok('turning off someone else''s phone does nothing',
    exists (select 1 from public.push_subscription where endpoint = 'https://push.example/l1-9' and user_id = L1), v::text);
  v := t.as_user(L1, format('select public.push_unsubscribe(%L)', 'https://push.example/l1-9'));
  perform t.ok('turning off her own phone removes it', not exists (select 1 from public.push_subscription where endpoint = 'https://push.example/l1-9')
    and (v->>'devices')::int = 8, v::text);
  -- a caregiver's phone row written straight into the table (cannot happen through the screens) still gets nothing below
  insert into public.push_subscription (user_id, endpoint, p256dh, auth) values (C1, 'https://push.example/c1', P256, AUTH);
  insert into public.push_subscription (user_id, endpoint, p256dh, auth) values (O3, 'https://push.example/o3', P256, AUTH);

  -- 3. activities
  insert into public.calendar_entry (id, kind, title, facility_id, resident_id, starts_at, ends_at, notes, created_by, created_at)
  values (E1, 'resident_visit', 'Sally Brown checkup', F12, SALLY, (select at from pt where label = '14:00'),
          (select at from pt where label = '15:00'), 'Private note about Sally', O1, (select at from pt where label = 'd-1 10:00'));
  insert into public.calendar_entry_person (entry_id, user_id, added_at) values
    (E1, O1, (select at from pt where label = 'd-1 10:00')), (E1, C1, (select at from pt where label = 'd-1 10:00')),
    (E1, O3, (select at from pt where label = 'd-1 10:00'));
  -- O2 was asked to join E1 and has not answered
  insert into public.calendar_entry_person (entry_id, user_id, added_at, response, invited_by)
  values (E1, O2, (select at from pt where label = 'd-1 10:00'), 'invited', O1);
  -- E2: cancelled; E3: 7:30 AM (before 8, no morning reminder); E4: tomorrow 9 AM; E5: a meeting at a named place; E6: L1, added this morning
  insert into public.calendar_entry (id, kind, title, starts_at, ends_at, created_by, created_at, cancelled_at, cancelled_by)
  values (E2, 'meeting', 'Gone', (select at from pt where label = '14:00'), (select at from pt where label = '15:00'), O1,
          (select at from pt where label = 'd-1 10:00'), now(), O1);
  insert into public.calendar_entry (id, kind, title, starts_at, ends_at, created_by, created_at) values
    (E3, 'purchasing', 'Early', (select at from pt where label = '07:30'), (select at from pt where label = '07:30') + interval '1 hour', O1, now()),
    (E4, 'meeting', 'Tomorrow', (select at from pt where label = 'd+1 09:00'), (select at from pt where label = 'd+1 09:00') + interval '1 hour', O1, now());
  insert into public.calendar_entry (id, kind, title, starts_at, ends_at, created_by, created_at, location_type, location_name, location_address)
  values (E5, 'doctor_appointment', 'Bob to the clinic', (select at from pt where label = '15:00'), (select at from pt where label = '15:00') + interval '1 hour',
          O1, now(), 'doctor_office', 'Valley Clinic', '9 Main St');
  insert into public.calendar_entry (id, kind, title, starts_at, ends_at, created_by, created_at)
  values (E6, 'meeting', 'Late add', (select at from pt where label = '15:00'), (select at from pt where label = '15:00') + interval '1 hour', L1, now());
  insert into public.calendar_entry_person (entry_id, user_id, added_at) values
    (E2, O1, (select at from pt where label = 'd-1 10:00')),
    (E3, O1, (select at from pt where label = 'd-1 10:00')),
    (E4, O1, (select at from pt where label = 'd-1 10:00')),
    (E5, O1, (select at from pt where label = 'd-1 10:00')),
    (E6, L1, (select at from pt where label = '07:30'));

  -- 4. what is due when
  select count(*) into n from public.calendar_push_due((select at from pt where label = '06:55'));
  perform t.ok('nothing at 6:55 AM except the 7:30 activity''s one-hour reminder',
    n = 1 and exists (select 1 from public.calendar_push_due((select at from pt where label = '06:55')) d where d.entry_id = E3 and d.kind = 'hour'), n::text);
  perform t.ok('morning reminders start at 7:00 AM',
    exists (select 1 from public.calendar_push_due((select at from pt where label = '07:00')) d where d.entry_id = E1 and d.kind = 'morning' and d.user_id = O1));
  create temp table due705 on commit drop as select * from public.calendar_push_due((select at from pt where label = '07:05'));
  perform t.ok('7:05 AM: O1 gets the morning reminder for her 2 PM visit', exists (select 1 from due705 where entry_id = E1 and user_id = O1 and kind = 'morning'));
  perform t.ok('a caregiver on the activity gets nothing (not a calendar seat)', not exists (select 1 from due705 where user_id = C1));
  perform t.ok('an inactive overseer gets nothing', not exists (select 1 from due705 where user_id = O3));
  perform t.ok('a request she has not answered gets nothing', not exists (select 1 from due705 where user_id = O2));
  perform t.ok('a cancelled activity gets nothing', not exists (select 1 from due705 where entry_id = E2));
  perform t.ok('an activity before 8 AM gets no morning reminder', not exists (select 1 from due705 where entry_id = E3 and kind = 'morning'));
  perform t.ok('tomorrow''s activity gets no reminder today', not exists (select 1 from public.calendar_push_due((select at from pt where label = '20:00')) where entry_id = E4));
  perform t.ok('someone added this morning gets no morning reminder', not exists (select 1 from due705 where entry_id = E6));
  select * into r from due705 where entry_id = E1 and user_id = O1;
  perform t.ok('the text is the kind, the time and the home', r.title = 'Resident visit today' and r.body = 'Starts at 2:00 PM · Oak',
    coalesce(r.title, '') || ' | ' || coalesce(r.body, ''));
  perform t.ok('the text never carries the title, the notes or the resident''s name',
    (select bool_and(position('Sally' in title || body) = 0 and position('Private' in title || body) = 0 and position('checkup' in title || body) = 0) from due705));
  perform t.ok('the link opens the calendar on that day', r.url = '/my-calendar?date=2026-12-28', r.url);
  perform t.ok('her phone is in the list to send to', jsonb_array_length(r.devices) = 1 and r.devices->0->>'endpoint' = 'https://push.example/o1', r.devices::text);
  select * into r from due705 where entry_id = E5;
  perform t.ok('a named place is shown', r.title = 'Doctor''s appointment today' and r.body = 'Starts at 3:00 PM · Valley Clinic', coalesce(r.body, ''));

  -- 5. sent once
  perform t.ok('the first claim sends it', public.calendar_push_claim(E1, O1, 'morning', (select at from pt where label = '14:00')));
  perform t.ok('a second claim (another run) does not', not public.calendar_push_claim(E1, O1, 'morning', (select at from pt where label = '14:00')));
  perform t.ok('a sent reminder is not due again',
    not exists (select 1 from public.calendar_push_due((select at from pt where label = '07:30')) where entry_id = E1 and kind = 'morning'));
  s1 := (select id from public.push_subscription where endpoint = 'https://push.example/o1');
  perform public.calendar_push_record(E1, O1, 'morning', (select at from pt where label = '14:00'), jsonb_build_array(jsonb_build_object('id', s1, 'status', 201)));
  perform t.ok('the send log records how many phones took it',
    exists (select 1 from public.calendar_push_sent where entry_id = E1 and user_id = O1 and kind = 'morning' and devices = 1 and delivered = 1));
  perform t.ok('the one-hour reminder comes at 1 PM', exists (select 1 from public.calendar_push_due((select at from pt where label = '13:05')) where entry_id = E1 and kind = 'hour' and user_id = O1)
    and not exists (select 1 from public.calendar_push_due((select at from pt where label = '13:05')) where entry_id = E1 and kind = 'morning'));
  perform t.ok('someone added this morning still gets the one-hour reminder',
    exists (select 1 from public.calendar_push_due((select at from pt where label = '14:05')) where entry_id = E6 and kind = 'hour' and user_id = L1));
  perform t.ok('nothing after it starts', not exists (select 1 from public.calendar_push_due((select at from pt where label = '14:05')) where entry_id = E1));
  -- moved to 3 PM: new reminders
  update public.calendar_entry set starts_at = (select at from pt where label = '15:00'), ends_at = (select at from pt where label = '15:00') + interval '1 hour' where id = E1;
  perform t.ok('a moved activity gets a new one-hour reminder', exists (select 1 from public.calendar_push_due((select at from pt where label = '14:05')) where entry_id = E1 and kind = 'hour'));
  -- O2 accepts: from then on she is reminded
  update public.calendar_entry_person set response = 'accepted', responded_at = (select at from pt where label = '07:30') where entry_id = E1 and user_id = O2;
  perform t.ok('once she accepts (early enough) she gets the one-hour reminder',
    exists (select 1 from public.calendar_push_due((select at from pt where label = '14:05')) where entry_id = E1 and user_id = O2 and kind = 'hour'));
  perform t.ok('accepting after 7 AM: no morning reminder that day',
    not exists (select 1 from public.calendar_push_due((select at from pt where label = '07:30') + interval '1 minute') where entry_id = E1 and user_id = O2 and kind = 'morning'));

  -- 6. dead phones
  perform public.calendar_push_record(null, null, null, null, jsonb_build_array(jsonb_build_object('id', s1, 'status', 410)));
  perform t.ok('a phone that says the address is gone (410) is turned off', (select disabled_at is not null from public.push_subscription where id = s1));
  perform t.ok('a turned-off phone gets nothing', not exists (select 1 from public.calendar_push_due((select at from pt where label = '14:05')) where user_id = O1));
  v := t.as_user(O1, 'select public.push_status()');
  perform t.ok('push_status counts only phones still on', (v->>'devices')::int = 0, v::text);
  v := t.as_user(O1, format('select public.push_subscribe(%L, %L, %L)', 'https://push.example/o1', P256, AUTH));
  perform t.ok('signing the phone up again turns it back on', (select disabled_at is null and fail_count = 0 from public.push_subscription where id = s1), v::text);
  for i in 1..4 loop
    perform public.calendar_push_record(null, null, null, null, jsonb_build_array(jsonb_build_object('id', s1, 'status', 500)));
  end loop;
  perform t.ok('4 failures in a row leave it on', (select disabled_at is null and fail_count = 4 from public.push_subscription where id = s1));
  perform public.calendar_push_record(null, null, null, null, jsonb_build_array(jsonb_build_object('id', s1, 'status', 201)));
  perform t.ok('a success resets the count', (select fail_count = 0 and last_sent_at is not null from public.push_subscription where id = s1));
  for i in 1..5 loop
    perform public.calendar_push_record(null, null, null, null, jsonb_build_array(jsonb_build_object('id', s1, 'status', 0)));
  end loop;
  perform t.ok('5 failures in a row turn it off', (select disabled_at is not null from public.push_subscription where id = s1));

  -- 7. the test send
  perform t.ok('push_devices_of: a caregiver''s row is never handed out', public.push_devices_of(C1) = '[]'::jsonb);
  perform t.ok('push_devices_of: Leadership''s own phones', jsonb_array_length(public.push_devices_of(L1)) = 8, public.push_devices_of(L1)::text);
end
$$;
