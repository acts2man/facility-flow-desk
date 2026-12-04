-- Part B2 (after the migration): the REAL walkthrough flow, as the overseer, to prove WHICH status clears the urgent alert.
-- Mark done on a task with no reviewer writes status 'approved' (src/pages/Tasks.jsx, the "No reviewer" branch). A walkthrough
-- task never gets a reviewer. Negative control: the status 'submitted' (what Mark done writes when a reviewer exists) must NOT clear it.
do $b2$
declare r jsonb; w uuid; d date; ip22 uuid; ip33 uuid; ip40 uuid; t22 uuid; t33 uuid; t40 uuid; a33 uuid; a40 uuid; n int; o int; msg text;
  over uuid := 'bfbe687a-fc4e-4089-a85c-ed788e33f0f2';
begin
  select id into ip22 from public.walkthrough_item where code = 'P22'; select id into ip33 from public.walkthrough_item where code = 'P33'; select id into ip40 from public.walkthrough_item where code = 'P40';
  d := public.overseer__today() - 7;
  perform pg_temp.as_user(over);
  r := public.walkthrough_start('221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc', d, gen_random_uuid()); w := (r->'walkthrough'->>'id')::uuid;
  r := public.walkthrough_stamp_arrival(w, w || '/' || gen_random_uuid() || '.jpg');
  r := public.walkthrough_stamp_departure(w, w || '/' || gen_random_uuid() || '.jpg');
  r := public.walkthrough_save_answers(w, jsonb_build_array(
    jsonb_build_object('item_id', ip33, 'status', 'needs_attention', 'maintenance_route', 'self', 'urgent', true),
    jsonb_build_object('item_id', ip40, 'status', 'not_met', 'maintenance_route', 'self', 'urgent', true),
    jsonb_build_object('item_id', ip22, 'status', 'not_met', 'maintenance_route', 'self')));
  r := public.walkthrough_submit(w);
  reset role;
  insert into extra (line) values ('INFO|real Submit: tasks_created=' || (r->>'tasks_created') || ' urgent_alerts=' || (r->>'urgent_alerts'));
  select task_id, id into t33, a33 from public.walkthrough_answer where walkthrough_id = w and item_id = ip33;
  select task_id, id into t40, a40 from public.walkthrough_answer where walkthrough_id = w and item_id = ip40;
  select task_id into t22 from public.walkthrough_answer where walkthrough_id = w and item_id = ip22;
  select count(*) into n from public.task where id in (t22, t33, t40) and reviewer_id is not null;
  insert into extra (line) values ((case when n = 0 then 'PASS' else 'FAIL' end) || '|walkthrough tasks have NO reviewer (reviewers set: ' || n || ' of 3), so Mark done closes them straight to approved');
  select count(*) into o from public.system_alert where source_entity_type = 'walkthrough_answer' and source_entity_id in (a33::text, a40::text) and alert_type = 'walkthrough_urgent' and resolved_at is null;
  insert into extra (line) values ((case when o = 2 then 'PASS' else 'FAIL' end) || '|two urgent red alerts are open before anything is closed (open=' || o || ')');
  -- negative control: status 'submitted'
  begin
    perform pg_temp.as_user(over);
    update public.task set status = 'submitted', submitted_at = now() where id = t33;
    get diagnostics n = row_count;
    reset role;
    select count(*) into o from public.system_alert where source_entity_id = a33::text and alert_type = 'walkthrough_urgent' and resolved_at is null;
    insert into extra (line) values ((case when o = 1 then 'PASS' else 'FAIL' end) || '|status SUBMITTED (rows changed=' || n || ') does NOT clear the red alert (open=' || o || '): the trigger fires on approved only');
  exception when others then
    reset role;
    get stacked diagnostics msg = message_text;
    insert into extra (line) values ('INFO|writing status submitted on a walkthrough task was refused by the existing guard: ' || msg);
  end;
  -- the exact Mark done write (no reviewer): src/pages/Tasks.jsx
  perform pg_temp.as_user(over);
  update public.task set status = 'approved', reviewed_at = now(), closed_at = now(), last_activity_at = now(), first_submitted_at = coalesce(first_submitted_at, now()) where id = t40;
  get diagnostics n = row_count;
  reset role;
  select count(*) into o from public.system_alert where source_entity_id = a40::text and alert_type = 'walkthrough_urgent' and resolved_at is null;
  insert into extra (line) values ((case when n = 1 and o = 0 then 'PASS' else 'FAIL' end) || '|Mark done as the overseer (pending -> approved, the exact columns Tasks.jsx writes) clears the red alert (rows=' || n || ', still open=' || o || ')');
  select count(*) into o from public.system_alert where source_entity_id = a33::text and alert_type = 'walkthrough_urgent' and resolved_at is null;
  insert into extra (line) values ((case when o <= 1 then 'PASS' else 'FAIL' end) || '|closing P40 left the other urgent item''s alert alone (P33 alert open=' || o || ', it was not touched by closing P40)');
end $b2$;
-- Part C (after the migration): the same scenarios again, then compare and report.
do $c$
declare w uuid; i_item uuid; t text; out text := ''; n_pass int := 0; n_fail int := 0; b text; a text; ok boolean; added text; removed text;
begin
  select v::uuid into w from ctx where k = 'w'; select v::uuid into i_item from ctx where k = 'item';
  insert into trgs select 'after', t.tgname, md5(pg_get_triggerdef(t.oid)) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal;
  foreach t in array array['birthday_report', 'cash_envelope_pickup', 'pcp_chase_home', 'recurring_task'] loop
    insert into sigs values ('after', t, pg_temp.scen(t, w, i_item, '00e331ef-95d2-4d7a-bed9-96900b569ccf', '06e47972-6378-461c-8706-4d1204a95267'));
  end loop;
  foreach t in array array['birthday_report', 'cash_envelope_pickup', 'pcp_chase_home', 'recurring_task'] loop
    select sig into b from sigs where phase = 'before' and task_type = t;
    select sig into a from sigs where phase = 'after' and task_type = t;
    ok := b = a and b not like 'ERROR%' and b like '%TRAP_alert=OPEN';
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|' || t || E' behaves identically before and after the migration, and the trap alert stays OPEN\n   BEFORE: ' || b || E'\n   AFTER : ' || a || E'\n';
  end loop;
  select string_agg(tgname, ', ') into added from (select tgname || ' ' || def_md5 tgname from trgs where phase = 'after' except select tgname || ' ' || def_md5 from trgs where phase = 'before') q;
  select string_agg(tgname, ', ') into removed from (select tgname || ' ' || def_md5 tgname from trgs where phase = 'before' except select tgname || ' ' || def_md5 from trgs where phase = 'after') q;
  ok := (select count(*) from trgs where phase = 'after') = (select count(*) from trgs where phase = 'before') + 1
        and split_part(added, ' ', 1) = 'trg_task_walkthrough_item_clear_urgent_alert' and removed is null;
  if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
  out := out || (case when ok then 'PASS' else 'FAIL' end) || '|the ONLY change to the triggers on task is one added trigger: ' || coalesce(split_part(added, ' ', 1), 'NONE') || '; changed or removed: ' || coalesce(removed, 'none')
         || ' (before=' || (select count(*) from trgs where phase = 'before') || ', after=' || (select count(*) from trgs where phase = 'after') || E')\n';
  n_pass := n_pass + (select count(*) from extra where line like 'PASS|%'); n_fail := n_fail + (select count(*) from extra where line like 'FAIL|%');
  out := out || coalesce((select string_agg(line, E'\n' order by i) from extra), '');
  raise exception E'DRY RUN, ROLLED BACK ON PURPOSE\nPASS=% FAIL=%\n%', n_pass, n_fail, out;
end $c$;
