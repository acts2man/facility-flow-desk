-- Groups and blocks (migration *_calendar_groups_and_blocks.sql). Run AFTER round 1 and round 2 checks have passed on the
-- previous functions and the new migration is applied. t.as_user(uid, sql) answers the statement's jsonb, or {sqlstate} on error.
insert into public.user_profile (id, email, first_name, last_name, is_active) values
 ('00000000-0000-0000-0000-0000000000d1', 'pl1@x.test', 'Pla', 'One', true),
 ('00000000-0000-0000-0000-0000000000d2', 'pl2@x.test', 'Pla', 'Two', true),
 ('00000000-0000-0000-0000-0000000000e1', 'off1@x.test', 'Off', 'Manager', true),
 ('00000000-0000-0000-0000-0000000000e2', 'rsc@x.test', 'Res', 'Coord', true),
 ('00000000-0000-0000-0000-0000000000e3', 'x@x.test', 'Ine', 'Active', false);
insert into public.functional_assignment (user_email, assigned_role, created_at) values
 ('pl1@x.test', 'placement_agent', now()), ('pl2@x.test', 'placement_agent', now()),
 ('off1@x.test', 'office_manager', now()), ('rsc@x.test', 'resident_services_coordinator', now()),
 ('x@x.test', 'placement_agent', now());
do $$
declare
  O1 uuid := '00000000-0000-0000-0000-0000000000a1'; L1 uuid := '00000000-0000-0000-0000-0000000000b1';
  L2 uuid := '00000000-0000-0000-0000-0000000000b2'; C1 uuid := '00000000-0000-0000-0000-0000000000c1';
  C2 uuid := '00000000-0000-0000-0000-0000000000c2';
  P1 uuid := '00000000-0000-0000-0000-0000000000d1'; P2 uuid := '00000000-0000-0000-0000-0000000000d2';
  E1 uuid := '00000000-0000-0000-0000-0000000000e1'; E2 uuid := '00000000-0000-0000-0000-0000000000e2';
  IN1 uuid := '00000000-0000-0000-0000-0000000000e3';
  F12 uuid := '00000000-0000-0000-0000-000000000f12';
  d date := public.calendar__today();
  v jsonb; bid uuid; n int; it jsonb; ppl jsonb;
  qs text; qe text;
  sv text := 'select public.calendar_entry_save(p_id => %L, p_kind => %L, p_title => %L, p_facility_id => %L, p_resident_id => %L,'
          || ' p_starts_at => %s, p_ends_at => %s, p_notes => %L, p_people => %L, p_add_tasks => %L)';
  rd text := 'select public.calendar_read(%L, %L, %L)';
begin
  qs := quote_literal(to_char((d + 4 + time '10:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  qe := quote_literal(to_char((d + 4 + time '11:00') at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));

  -- shape and locks
  perform t.ok('groups', public.calendar__group_of('placement_agent') = 'placement' and public.calendar__group_of('office_manager') = 'office'
    and public.calendar__group_of('accounting_manager') = 'office' and public.calendar__group_of('resident_services_coordinator') = 'office'
    and public.calendar__group_of('app_manager') = 'executive' and public.calendar__group_of('home_overseer') = 'overseer'
    and public.calendar__group_of('caregiver') is null);
  perform t.ok('calendar_block: no client privileges',
    not has_table_privilege('authenticated', 'public.calendar_block', 'select') and not has_table_privilege('anon', 'public.calendar_block', 'select')
    and not has_table_privilege('authenticated', 'public.calendar_block', 'insert'));
  perform t.ok('anon cannot run the block functions',
    not has_function_privilege('anon', 'public.calendar_block_save(uuid, date, date, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.calendar_block_cancel(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.calendar__group_of(text)', 'execute'));

  -- who has a calendar
  perform t.ok('placement agent opens the calendar', (t.as_user(P1, 'select public.calendar_people()'))->>'ok' = 'true');
  perform t.ok('office manager opens the calendar', (t.as_user(E1, 'select public.calendar_people()'))->>'ok' = 'true');
  perform t.ok('accounting manager now opens it', (t.as_user(C2, 'select public.calendar_people()'))->>'ok' = 'true');
  perform t.ok('caregiver still refused', (t.as_user(C1, 'select public.calendar_people()'))->>'sqlstate' = '42501');
  perform t.ok('inactive placement login refused', (t.as_user(IN1, 'select public.calendar_people()'))->>'sqlstate' = '42501');

  -- relations
  perform set_config('request.jwt.claim.sub', L1::text, true);
  perform t.ok('executive: every group is open to her',
    public.calendar__relation(P1) = 'leadership' and public.calendar__relation(E1) = 'leadership' and public.calendar__relation(O1) = 'leadership'
    and public.calendar__relation(L2) = 'leadership' and public.calendar__relation(C1) is null and public.calendar__relation(IN1) is null);
  perform set_config('request.jwt.claim.sub', L2::text, true);
  perform t.ok('home director: overseers only, as before',
    public.calendar__relation(O1) = 'leadership' and public.calendar__relation(P1) is null and public.calendar__relation(E1) is null
    and public.calendar__relation(L1) is null);
  perform set_config('request.jwt.claim.sub', P1::text, true);
  perform t.ok('placement: nobody else until they share',
    public.calendar__relation(P1) = 'self' and public.calendar__relation(P2) is null and public.calendar__relation(E1) is null
    and public.calendar__relation(O1) is null and public.calendar__relation(L1) is null);
  perform set_config('request.jwt.claim.sub', '', true);

  v := t.as_user(P2, 'select public.calendar_read(current_date, current_date, array[''00000000-0000-0000-0000-0000000000d1'']::uuid[])');
  perform t.ok('a colleague cannot read an unshared calendar', v->>'sqlstate' = '42501', v::text);
  v := t.as_user(P1, format('select public.calendar_share_set(%L, true)', E1));
  perform t.ok('cannot share across groups', v->>'ok' = 'false' and v->>'code' = 'invalid_viewer', v::text);
  v := t.as_user(P1, format('select public.calendar_share_set(%L, true)', O1));
  perform t.ok('cannot share with an overseer either', v->>'code' = 'invalid_viewer', v::text);
  v := t.as_user(P1, 'select public.calendar_share_list()');
  perform t.ok('share list shows only her own team', v->>'group' = 'placement' and jsonb_array_length(v->'overseers') = 1
    and v->'overseers'->0->>'user_id' = P2::text, v::text);
  v := t.as_user(P1, format('select public.calendar_share_set(%L, true)', P2));
  perform t.ok('placement shares with placement', (v->>'ok')::boolean, v::text);
  perform set_config('request.jwt.claim.sub', P2::text, true);
  perform t.ok('P2 now sees P1 as shared', public.calendar__relation(P1) = 'shared');
  perform set_config('request.jwt.claim.sub', P1::text, true);
  perform t.ok('P1 does not see P2 (one way)', public.calendar__relation(P2) is null);
  perform set_config('request.jwt.claim.sub', '', true);
  v := t.as_user(C1, 'select public.calendar_share_list()');
  perform t.ok('caregiver cannot share', v->>'sqlstate' = '42501');
  v := t.as_user(L1, 'select public.calendar_share_list()');
  perform t.ok('executive has nothing to share (sees all)', v->>'sqlstate' = '42501');

  -- people list for the executive
  ppl := (t.as_user(L1, 'select public.calendar_people()'))->'people';
  perform t.ok('executive list carries groups', (select count(*) from jsonb_array_elements(ppl) x where x->>'group' = 'placement') = 2
    and (select count(*) from jsonb_array_elements(ppl) x where x->>'group' = 'office') >= 3
    and (select count(*) from jsonb_array_elements(ppl) x where x->>'group' = 'overseer') >= 2, ppl::text);
  ppl := (t.as_user(L2, 'select public.calendar_people()'))->'people';
  perform t.ok('home director list has no placement or office', not exists (select 1 from jsonb_array_elements(ppl) x where x->>'group' in ('placement', 'office')), ppl::text);

  -- adding to calendars
  v := t.as_user(P1, format(sv, null, 'meeting', 'Tour prep', F12, null, qs, qe, null, null, false));
  perform t.ok('placement adds to her own calendar, any active home', (v->>'ok')::boolean, v::text);
  v := t.as_user(P1, format(sv, null, 'meeting', 'For her', null, null, qs, qe, null, array[P2], false));
  perform t.ok('placement cannot add to a colleague''s calendar', v->>'code' = 'not_allowed' or v->>'code' = 'invalid_people', v::text);
  v := t.as_user(L1, format(sv, null, 'meeting', 'Team meeting', null, null, qs, qe, null, array[L1, P1, E1, O1], false));
  perform t.ok('executive adds one meeting to placement, office and overseer calendars', (v->>'ok')::boolean
    and (select count(*) from public.calendar_entry_person where entry_id = (v->>'entry_id')::uuid) = 4, v::text);
  v := t.as_user(L2, format(sv, null, 'meeting', 'HD meeting', null, null, qs, qe, null, array[L2, P1], false));
  perform t.ok('home director cannot add to placement', v->>'code' = 'invalid_people', v::text);
  v := t.as_user(L2, format(sv, null, 'meeting', 'HD meeting', null, null, qs, qe, null, array[L2, O1], false));
  perform t.ok('home director can still add to an overseer', (v->>'ok')::boolean, v::text);

  -- block yourself out
  v := t.as_user(P1, format('select public.calendar_block_save(null, %L, %L, %L, %L)', d + 1, d + 3, 'sick', 'flu'));
  perform t.ok('block saved', (v->>'ok')::boolean, v::text);
  bid := (v->>'id')::uuid;
  v := t.as_user(P1, format(rd, d, d + 7, array[P1]));
  select x into it from jsonb_array_elements(v->'items') x where x->>'id' = 'block:' || bid;
  perform t.ok('owner sees the reason and note', it->>'title' = 'Out: sick' and it->>'notes' = 'flu' and it->>'source' = 'time_off'
    and it->>'date' = (d + 1)::text and it->>'end_date' = (d + 3)::text, it::text);
  v := t.as_user(L1, format(rd, d, d + 7, array[P1]));
  select x into it from jsonb_array_elements(v->'items') x where x->>'id' = 'block:' || bid;
  perform t.ok('executive sees the reason', it->>'title' = 'Out: sick', it::text);
  v := t.as_user(P2, format(rd, d, d + 7, array[P1]));
  select x into it from jsonb_array_elements(v->'items') x where x->>'id' = 'block:' || bid;
  perform t.ok('a shared colleague sees only "Out"', it->>'title' = 'Out' and it->>'reason' is null and it->>'notes' is null, it::text);
  v := t.as_user(P2, format('select public.calendar_block_cancel(%L)', bid));
  perform t.ok('someone else cannot cancel it', exists (select 1 from public.calendar_block where id = bid and cancelled_at is null), v::text);
  v := t.as_user(P2, format('select public.calendar_block_save(%L, %L, %L, %L, null)', bid, d, d + 9, 'vacation'));
  perform t.ok('someone else cannot change it', v->>'code' = 'not_found', v::text);
  v := t.as_user(P1, format('select public.calendar_block_save(null, %L, %L, %L, null)', d, d + 1, 'party'));
  perform t.ok('bad reason refused', v->>'code' = 'invalid_reason', v::text);
  v := t.as_user(P1, format('select public.calendar_block_save(null, %L, %L, %L, null)', d + 5, d + 4, 'sick'));
  perform t.ok('end before start refused', v->>'code' = 'invalid_dates', v::text);
  v := t.as_user(P1, format('select public.calendar_block_save(null, %L, %L, %L, null)', d - 90, d - 80, 'sick'));
  perform t.ok('far past refused', v->>'code' = 'invalid_dates', v::text);
  v := t.as_user(C1, format('select public.calendar_block_save(null, %L, %L, %L, null)', d, d + 1, 'sick'));
  perform t.ok('caregiver cannot block', v->>'sqlstate' = '42501', v::text);
  v := t.as_user(O1, format('select public.calendar_block_save(null, %L, %L, %L, null)', d + 20, d + 24, 'vacation'));
  perform t.ok('an overseer can block herself too', (v->>'ok')::boolean, v::text);
  v := t.as_user(P1, format('select public.calendar_block_save(%L, %L, %L, %L, null)', bid, d + 1, d + 2, 'personal'));
  perform t.ok('owner can change it', (v->>'ok')::boolean and (select reason from public.calendar_block where id = bid) = 'personal', v::text);
  v := t.as_user(P2, format('select public.calendar_out_on(%L, %L::uuid[])', d + 1, array[P1, E1]));
  perform t.ok('out-on names the blocked colleague and nobody else', jsonb_array_length(v->'out') = 1 and v->'out'->0->>'user_id' = P1::text, v::text);
  perform t.ok('out-on never carries the reason', position('personal' in v::text) = 0 and position('flu' in v::text) = 0, v::text);
  v := t.as_user(P2, format('select public.calendar_out_on(%L, %L::uuid[])', d + 9, array[P1]));
  perform t.ok('out-on is empty on a free day', jsonb_array_length(v->'out') = 0, v::text);
  v := t.as_user(C1, format('select public.calendar_out_on(%L, %L::uuid[])', d + 1, array[P1]));
  perform t.ok('caregiver cannot ask out-on', v->>'sqlstate' = '42501', v::text);
  v := t.as_user(P1, format('select public.calendar_block_cancel(%L)', bid));
  v := t.as_user(P1, format(rd, d, d + 7, array[P1]));
  perform t.ok('cancelled block is gone from the calendar', not exists (select 1 from jsonb_array_elements(v->'items') x where x->>'id' = 'block:' || bid));
  perform t.ok('and kept in the table', exists (select 1 from public.calendar_block where id = bid and cancelled_at is not null));
end $$;
