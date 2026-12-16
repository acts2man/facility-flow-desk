-- Checks run after the migration on the local model. Each failure raises.
do $c$
declare
  r_res uuid := gen_random_uuid(); r_res2 uuid := gen_random_uuid(); r_nocase uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); pp uuid := gen_random_uuid(); mc uuid := gen_random_uuid();
  c_pp uuid; c_mc uuid; c_closed uuid; n1 uuid; n2 uuid; n3 uuid; n4 uuid; n5 uuid;
  e record; b record; cnt int; open_items int;
  fails text[] := '{}';
begin
  insert into user_profile values (a, 'desk@example.test', 'Pat', 'Desk', null);
  insert into resident (id) values (r_res), (r_res2), (r_nocase);
  insert into payer_alias (id, alias, collections_track) values (pp,'Private Pay','private_pay'), (mc,'MasterCare LT','mastercare');
  insert into collection_case (resident_id, llc_id, payer_alias_id, balance_due, next_follow_up_date, last_attempt_date, attempt_count)
    values (r_res, 'LLC-0001', pp, 500, '2026-12-20', '2026-12-01', 2) returning id into c_pp;
  insert into collection_case (resident_id, llc_id, payer_alias_id, balance_due) values (r_res, 'LLC-0001', mc, 9000) returning id into c_mc;
  insert into collection_case (resident_id, llc_id, payer_alias_id, status, balance_due) values (r_res2, 'LLC-0002', pp, 'closed', 0) returning id into c_closed;
  insert into collections_worklist_item (work_date, collection_case_id) values ('2026-12-01', c_pp);
  select * into b from collection_case where id = c_pp;

  -- 1. billing_collections note -> one 'note' effort on the private-pay case (beats the larger MasterCare one)
  insert into resident_note (resident_id, llc_id, note_type, body, author_user_id, created_at)
    values (r_res, 'LLC-0001', 'billing_collections', '  Spoke with daughter, pays Friday.  ', a, '2026-12-17 06:30+00') returning id into n1;
  select * into e from collection_effort where source_note_id = n1;
  if e.id is null then fails := array_append(fails, ('no effort')::text); end if;
  if e.collection_case_id <> c_pp then fails := array_append(fails, ('wrong case (MasterCare preferred?)')::text); end if;
  if e.outcome <> 'note' or e.contact_method <> 'other' or e.amount_collected <> 0 then fails := array_append(fails, ('wrong values')::text); end if;
  if e.notes <> 'Spoke with daughter, pays Friday.' then fails := array_append(fails, ('body not trimmed')::text); end if;
  if e.performed_by <> 'Pat Desk' then fails := array_append(fails, (('author ' || coalesce(e.performed_by,'null')))::text); end if;
  if e.contact_date <> '2026-12-16' then fails := array_append(fails, (('Pacific date ' || e.contact_date))::text); end if;
  if e.payer_alias_id <> pp or e.llc_id <> 'LLC-0001' then fails := array_append(fails, ('payer/llc')::text); end if;

  -- 2. case untouched, queue item untouched
  if exists (select 1 from collection_case where id = c_pp and (last_attempt_date is distinct from b.last_attempt_date
      or next_follow_up_date is distinct from b.next_follow_up_date or attempt_count <> b.attempt_count or status <> b.status))
    then fails := array_append(fails, ('case moved')::text); end if;
  select count(*) into open_items from collections_worklist_item where collection_case_id = c_pp and status = 'open';
  if open_items <> 1 then fails := array_append(fails, ('queue item closed')::text); end if;

  -- 3. other note types, deleted, blank, no case: nothing
  insert into resident_note (resident_id, note_type, body, author_user_id) values (r_res, 'care', 'x', a) returning id into n2;
  insert into resident_note (resident_id, note_type, body, author_user_id) values (r_res, 'billing_collections', '   ', a) returning id into n3;
  insert into resident_note (resident_id, note_type, body, author_user_id) values (r_nocase, 'billing_collections', 'no case', a) returning id into n4;
  insert into resident_note (resident_id, note_type, body, author_user_id, deleted_at) values (r_res, 'billing_collections', 'gone', a, now());
  select count(*) into cnt from collection_effort where source_note_id in (n2, n3, n4);
  if cnt <> 0 then fails := array_append(fails, ('unwanted efforts')::text); end if;
  if (select count(*) from collection_effort) <> 1 then fails := array_append(fails, ('extra effort rows')::text); end if;

  -- 4. closed case used when it is the only one; unknown author -> Unattributed
  insert into resident_note (resident_id, note_type, body, author_user_id) values (r_res2, 'billing_collections', 'old account', null) returning id into n5;
  select * into e from collection_effort where source_note_id = n5;
  if e.collection_case_id is distinct from c_closed or e.performed_by <> 'Unattributed' then fails := array_append(fails, ('closed-case / unattributed')::text); end if;

  -- 5. a real call still moves the case (followup body restated correctly)
  insert into collection_effort (collection_case_id, contact_method, outcome, contact_date) values (c_pp, 'phone', 'no_answer', '2026-12-16');
  if (select last_attempt_date from collection_case where id = c_pp) <> '2026-12-16' then fails := array_append(fails, ('call did not move case')::text); end if;
  if (select next_follow_up_date from collection_case where id = c_pp) <> '2026-12-18' then fails := array_append(fails, ('call next date')::text); end if;

  -- 6. helpers and grants
  if public.collection_effort_is_attempt('note','other','x') then fails := array_append(fails, ('note counted as attempt')::text); end if;
  if not public.collection_effort_is_attempt('no_answer','phone','x') then fails := array_append(fails, ('call not attempt')::text); end if;
  if has_function_privilege('authenticated', 'public.resident_note_to_collections_history()', 'execute') then fails := array_append(fails, ('authenticated can execute')::text); end if;
  if has_function_privilege('anon', 'public.apply_collection_effort_followup()', 'execute') then fails := array_append(fails, ('anon can execute followup')::text); end if;

  -- 7. a fault in the history step never stops the note saving
  alter table collection_effort add constraint tmp_block check (notes <> 'boom');
  insert into resident_note (resident_id, llc_id, note_type, body, author_user_id) values (r_res, 'LLC-0001', 'billing_collections', 'boom', a);
  if (select count(*) from resident_note where body = 'boom') <> 1 then fails := array_append(fails, ('note blocked by fault')::text); end if;
  alter table collection_effort drop constraint tmp_block;

  if array_length(fails, 1) > 0 then raise exception 'FAIL: %', fails; end if;
  raise notice 'PASS: all collections-notes checks';
end $c$;
