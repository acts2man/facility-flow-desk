do $c$
declare
  r uuid := gen_random_uuid(); a uuid := gen_random_uuid(); c uuid; c2 uuid; j jsonb; fails text[] := '{}';
  today date := (now() at time zone 'America/Los_Angeles')::date; n int;
begin
  insert into user_profile values (a, 'desk@example.test', 'Pat', 'Desk', null);
  insert into resident (id) values (r);
  insert into collection_case (resident_id, llc_id, balance_due, next_follow_up_date) values (r, 'LLC-0004', 3000, today) returning id into c;
  insert into collection_case (resident_id, llc_id, status) values (r, 'LLC-0004', 'closed') returning id into c2;
  insert into collections_worklist_item (work_date, collection_case_id) values (today, c);

  -- not allowed without the money-table seat
  perform set_config('request.jwt.claim.sub', a::text, true);
  perform set_config('test.money', 'off', true);
  begin
    perform public.collection_case_record_only(c, 'start', 'x', null, false);
    fails := array_append(fails, 'no gate'::text);
  exception when insufficient_privilege then null; end;
  perform set_config('test.money', 'on', true);

  -- validation
  if (public.collection_case_record_only(c, 'start', '  ', null, false)->>'ok')::boolean then fails := array_append(fails, 'blank reason accepted'::text); end if;
  if (public.collection_case_record_only(c, 'start', 'x', today, false)->>'ok')::boolean then fails := array_append(fails, 'review today accepted'::text); end if;
  if (public.collection_case_record_only(c, 'start', 'x', today + 400, false)->>'ok')::boolean then fails := array_append(fails, 'review > 1y accepted'::text); end if;
  if (public.collection_case_record_only(c, 'renew', 'x', null, false)->>'ok')::boolean then fails := array_append(fails, 'renew before start'::text); end if;
  if (public.collection_case_record_only(c2, 'start', 'x', null, false)->>'ok')::boolean then fails := array_append(fails, 'closed case'::text); end if;

  -- dry run writes nothing
  j := public.collection_case_record_only(c, 'start', 'Refuses to pay; Leadership aware.', null, true);
  if (select record_only_since from collection_case where id = c) is not null or (select count(*) from collection_effort) <> 0 then fails := array_append(fails, 'dry run wrote'::text); end if;

  -- start
  j := public.collection_case_record_only(c, 'start', 'Refuses to pay; Leadership aware.', null, false);
  if not (j->>'ok')::boolean then fails := array_append(fails, ('start: ' || j::text)); end if;
  if (select record_only_review_on from collection_case where id = c) <> (today + interval '3 months')::date then fails := array_append(fails, 'default review date'::text); end if;
  if (select status from collections_worklist_item where collection_case_id = c) <> 'deferred' then fails := array_append(fails, 'queue item not deferred'::text); end if;
  if not public.collections_case_stood_down(c, today) then fails := array_append(fails, 'not stood down'::text); end if;
  if public.collections_case_stood_down(c, (today + interval '3 months')::date) then fails := array_append(fails, 'still stood down on review day'::text); end if;
  select count(*) into n from collection_effort where collection_case_id = c and outcome = 'note' and performed_by = 'Pat Desk' and notes like 'Bill for the record only from %';
  if n <> 1 then fails := array_append(fails, 'history row'::text); end if;
  if (select next_follow_up_date from collection_case where id = c) <> today or (select last_attempt_date from collection_case where id = c) is not null
    then fails := array_append(fails, 'case dates moved'::text); end if;
  if (public.collection_case_record_only(c, 'start', 'again', null, false)->>'ok')::boolean then fails := array_append(fails, 'double start'::text); end if;

  -- renew, end
  j := public.collection_case_record_only(c, 'renew', 'Still no income.', today + 30, false);
  if (select record_only_review_on from collection_case where id = c) <> today + 30 then fails := array_append(fails, 'renew date'::text); end if;
  j := public.collection_case_record_only(c, 'end', null, null, false);
  if (select record_only_since from collection_case where id = c) is not null or public.collections_case_stood_down(c, today)
    then fails := array_append(fails, 'end'::text); end if;
  if (select count(*) from collection_effort where collection_case_id = c) <> 3 then fails := array_append(fails, 'history count'::text); end if;

  -- the arrangement arm still works
  insert into collection_payment_plan (collection_case_id, status) values (c, 'active');
  if public.collections_case_stood_down(c, today) then fails := array_append(fails, 'plan arm changed'::text); end if;

  if has_function_privilege('anon', 'public.collection_case_record_only(uuid,text,text,date,boolean)', 'execute') then fails := array_append(fails, 'anon execute'::text); end if;
  if array_length(fails, 1) > 0 then raise exception 'FAIL: %', fails; end if;
  raise notice 'PASS: all record-only checks';
end $c$;
