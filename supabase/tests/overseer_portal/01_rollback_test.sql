-- Overseer portal Slice 1: rolled-back proof. Run as ONE batch directly AFTER the text of
-- supabase/migrations/20261201140500_overseer_portal_core.sql (same call). It always ends in RAISE EXCEPTION, so nothing persists.
-- It borrows real login rows, gives them test roles INSIDE the transaction, and acts through the real `authenticated` role.

create function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

do $test$
declare
  res text[] := '{}';
  ids uuid[]; ems text[]; u_adm uuid; u_a uuid; u_b uuid; u_lead uuid; u_pio uuid; u_mark uuid; u_out uuid;
  f1 uuid; f2 uuid; hn1 text;
  i_rep uuid; i_shop uuid; i_clean uuid; i_mar uuid; i_safe uuid;
  wid uuid; wid2 uuid; wd uuid; wp uuid; r jsonb; r2 jsonb; n int; t_rep uuid; t_shop uuid; t_mar uuid;
  k uuid := gen_random_uuid(); pth text; v_due date; v_thu date;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at limit 6) s;
  select id into u_adm from public.user_profile where coalesce(is_active, false) and role = 'admin' order by created_at limit 1;
  u_a := ids[1]; u_b := ids[2]; u_lead := ids[3]; u_pio := ids[4]; u_mark := ids[5]; u_out := ids[6];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'executive_director'), (ems[4], 'caregiver'), (ems[5], 'caregiver'), (ems[6], 'caregiver');
  select id into f1 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int limit 1;
  select id into f2 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int desc limit 1;
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (u_a, ems[1], f1), (u_b, ems[2], f2);
  update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
  insert into public.maintenance_group_member (user_id, is_primary) values (u_pio, true), (u_mark, false);
  insert into public.overseer_practice_access (user_id) values (u_a);

  insert into public.walkthrough_item (code, section, section_label, sort, label, category, ask_urgent, find_it_first) values
    ('T01', 'physical_plant', 'Physical plant', 1, 'Test leaking faucet', 'maintenance', true, false),
    ('T02', 'physical_plant', 'Physical plant', 2, 'Test shower chair', 'shopping', false, true),
    ('T03', 'physical_plant', 'Physical plant', 3, 'Test dirty fridge', 'cleaning', false, false),
    ('T04', 'forms', 'Forms', 4, 'Test MAR entry missing', 'medications', false, false),
    ('T05', 'physical_plant', 'Physical plant', 5, 'Test smoke detector ok', 'safety', false, false);
  select id into i_rep from public.walkthrough_item where code = 'T01';
  select id into i_shop from public.walkthrough_item where code = 'T02';
  select id into i_clean from public.walkthrough_item where code = 'T03';
  select id into i_mar from public.walkthrough_item where code = 'T04';
  select id into i_safe from public.walkthrough_item where code = 'T05';

  -- access answers
  perform pg_temp.as_user(u_a); r := public.overseer_portal_my_access(); reset role;
  res := res || ('access A: overseer=' || (r->>'is_overseer') || ' homes=' || jsonb_array_length(r->'homes') || ' open=' || (r->>'portal_open'));
  perform pg_temp.as_user(u_lead); r := public.overseer_portal_my_access(); reset role;
  res := res || ('access lead: leadership=' || (r->>'is_leadership') || ' homes=' || jsonb_array_length(r->'homes'));
  perform pg_temp.as_user(u_out); r := public.overseer_portal_my_access(); reset role;
  res := res || ('access outsider: overseer=' || (r->>'is_overseer') || ' lead=' || (r->>'is_leadership') || ' homes=' || jsonb_array_length(r->'homes'));

  -- A starts a walkthrough; the same key returns the same one
  perform pg_temp.as_user(u_a);
  r := public.walkthrough_start(f1, current_date, k); wid := (r->'walkthrough'->>'id')::uuid;
  r2 := public.walkthrough_start(f1, current_date, k);
  res := res || ('start: same id on repeat=' || ((r2->'walkthrough'->>'id')::uuid = wid));
  r2 := public.walkthrough_start(f1, current_date, gen_random_uuid());
  res := res || ('start: second walkthrough same week returns first=' || ((r2->'walkthrough'->>'id')::uuid = wid));
  -- submit before arrival is refused
  r2 := public.walkthrough_submit(wid);
  res := res || ('submit before arrival: ok=' || (r2->>'ok') || ' ' || coalesce(r2->>'error', ''));
  pth := wid || '/' || gen_random_uuid() || '.jpg';
  r := public.walkthrough_stamp_arrival(wid, pth);
  res := res || ('arrival stamped by server clock: ' || (r->>'arrival_at') || ' ok=' || (r->>'ok'));
  r2 := public.walkthrough_stamp_arrival(wid, wid || '/' || gen_random_uuid() || '.jpg');
  res := res || ('arrival second stamp keeps first: ' || ((r2->>'arrival_at') = (r->>'arrival_at')));
  r := public.walkthrough_stamp_departure(wid, wid || '/' || gen_random_uuid() || '.jpg');
  res := res || ('departure stamped: ' || (r->>'departure_at'));
  r := public.walkthrough_save_answers(wid, jsonb_build_array(
    jsonb_build_object('item_id', i_rep, 'status', 'not_met', 'note', 'Faucet in bath 2 drips', 'urgent', true),
    jsonb_build_object('item_id', i_shop, 'status', 'needs_attention', 'note', 'Shower chair missing'),
    jsonb_build_object('item_id', i_clean, 'status', 'needs_attention', 'note', 'Fridge shelf sticky'),
    jsonb_build_object('item_id', i_mar, 'status', 'needs_attention', 'note', 'Tuesday evening not initialed', 'resident_label', 'R.S.'),
    jsonb_build_object('item_id', i_safe, 'status', 'met')));
  res := res || ('answers saved: ' || (r->>'saved'));
  r := public.walkthrough_save_answers(wid, jsonb_build_array(jsonb_build_object('item_id', i_safe, 'status', 'met')));
  reset role;
  select count(*) into n from public.walkthrough_answer where walkthrough_id = wid;
  res := res || ('answers rows after re-save (no duplicates, expect 5): ' || n);

  -- submit
  perform pg_temp.as_user(u_a);
  r := public.walkthrough_submit(wid); reset role;
  v_thu := public.overseer__week_start(current_date) + 3;
  res := res || ('submit: ok=' || (r->>'ok') || ' tasks=' || (r->>'tasks_created') || ' urgent_alerts=' || (r->>'urgent_alerts') || ' warn=' || coalesce(r->>'routing_warning', 'f'));
  for n in 1..jsonb_array_length(r->'tasks') loop
    res := res || ('  task: ' || (r->'tasks'->(n-1)->>'label') || ' | ' || (r->'tasks'->(n-1)->>'category') || ' | due '
      || (r->'tasks'->(n-1)->>'due_date') || ' | urgent ' || (r->'tasks'->(n-1)->>'urgent') || ' | owner is ' ||
      case when (r->'tasks'->(n-1)->>'assigned_to')::uuid = u_pio then 'PRIMARY(Pio)' when (r->'tasks'->(n-1)->>'assigned_to')::uuid = u_a then 'OVERSEER(A)' else 'OTHER' end);
  end loop;
  res := res || ('Thursday of this week = ' || v_thu || ' (' || to_char(v_thu, 'Dy') || ')');
  select id into t_rep from public.task where title = 'Test leaking faucet' and task_type = 'walkthrough_item';
  select id into t_shop from public.task where title like 'Find it: %shower chair%';
  select id into t_mar from public.task where title = 'Test MAR entry missing';
  select priority || '/' || source || '/' || status || '/' || task_type into pth from public.task where id = t_rep;
  res := res || ('repair task fields: ' || pth);
  perform pg_temp.as_user(u_a);
  r2 := public.walkthrough_submit(wid); reset role;
  res := res || ('submit again: already=' || (r2->>'already_submitted') || ' new tasks=' || (r2->>'tasks_created'));
  select count(*) into n from public.task where task_type = 'walkthrough_item';
  res := res || ('walkthrough tasks total after double submit (expect 4): ' || n);
  select count(*) into n from public.system_alert where alert_type = 'walkthrough_urgent' and resolved_at is null;
  res := res || ('urgent alerts open: ' || n);
  select count(*) into n from public.overseer_urgent_outbox;
  select string_agg(distinct recipient_user_id::text, ',') into pth from public.overseer_urgent_outbox;
  res := res || ('urgent outbox rows: ' || n || ' distinct people: ' || (select count(distinct recipient_user_id) from public.overseer_urgent_outbox) || ' Pio rows: ' || (select count(*) from public.overseer_urgent_outbox where recipient_user_id = u_pio));
  select count(*) into n from public.overseer_urgent_outbox where body ~* '(R\.S\.|resident)';
  res := res || ('outbox bodies mentioning a resident (expect 0): ' || n);

  -- isolation: B cannot see or start on A's home
  perform pg_temp.as_user(u_b);
  begin perform public.walkthrough_get(wid); res := res || 'FAIL B read A walkthrough'::text; exception when others then res := res || ('PASS B read A walkthrough refused ' || sqlstate); end;
  begin perform public.walkthrough_start(f1, current_date, gen_random_uuid()); res := res || 'FAIL B started on A home'::text; exception when others then res := res || ('PASS B start on A home refused ' || sqlstate); end;
  begin perform public.walkthrough_list_for_home(f1); res := res || 'FAIL B listed A home'::text; exception when others then res := res || ('PASS B list A home refused ' || sqlstate); end;
  r := public.overseer_today(null);
  res := res || ('B today: homes=' || jsonb_array_length(r->'homes') || ' tasks=' || jsonb_array_length(r->'tasks'));
  reset role;
  perform pg_temp.as_user(u_out);
  begin perform public.overseer_today(null); res := res || 'FAIL outsider opened today'::text; exception when others then res := res || ('PASS outsider today refused ' || sqlstate); end;
  begin perform public.walkthrough_items_list(); res := res || 'FAIL outsider read items'::text; exception when others then res := res || ('PASS outsider items refused ' || sqlstate); end;
  begin perform public.maintenance_repair_list('open'); res := res || 'FAIL outsider read repairs'::text; exception when others then res := res || ('PASS outsider repairs refused ' || sqlstate); end;
  reset role;

  -- leadership sees, cannot edit
  perform pg_temp.as_user(u_lead);
  r := public.overseer_today(null);
  res := res || ('lead today: homes=' || jsonb_array_length(r->'homes') || ' tasks=' || jsonb_array_length(r->'tasks'));
  r := public.walkthrough_get(wid); res := res || ('lead can read walkthrough: ' || (r->>'ok'));
  begin update public.task set status = 'approved' where id = t_rep; get diagnostics n = row_count; res := res || ('lead direct task update rows=' || n); exception when others then res := res || ('PASS lead direct task edit refused ' || sqlstate); end;
  begin perform public.maintenance_close(t_rep, 'x'); res := res || 'FAIL lead closed repair'::text; exception when others then res := res || ('PASS lead close repair refused ' || sqlstate); end;
  reset role;
  -- direct table access refused
  perform pg_temp.as_user(u_a);
  begin perform 1 from public.walkthrough limit 1; res := res || 'FAIL A read walkthrough table'::text; exception when others then res := res || ('PASS A direct table read refused ' || sqlstate); end;
  begin insert into public.task (title, task_type, assigned_to) values ('x', 'walkthrough_item', u_a); res := res || 'FAIL A inserted walkthrough task'::text; exception when others then res := res || ('PASS A direct task insert refused ' || sqlstate); end;
  begin perform public.overseer_portal_set_setting('route_to_home_admin_enabled', 'true'); res := res || 'FAIL A changed setting'::text; exception when others then res := res || ('PASS A setting change refused ' || sqlstate); end;
  reset role;

  -- A closes her own non-repair task (allowed: she is the assignee)
  perform pg_temp.as_user(u_a);
  update public.task set status = 'submitted' where id = t_mar;
  get diagnostics n = row_count; res := res || ('A updates her own MAR task status: rows=' || n);
  begin update public.task set assigned_to = u_b where id = t_mar; res := res || 'FAIL A reassigned task'::text; exception when others then res := res || ('PASS A reassign refused ' || sqlstate); end;
  begin update public.task set status = 'approved' where id = t_rep; get diagnostics n = row_count; res := res || ('A edit of the repair task rows=' || n || ' (0 expected: not hers)'); exception when others then res := res || ('PASS A edit of repair refused ' || sqlstate); end;
  reset role;

  -- Maintenance: on it, take over, close
  perform pg_temp.as_user(u_pio);
  r := public.maintenance_repair_list('open'); res := res || ('Pio sees repairs: ' || jsonb_array_length(r->'repairs'));
  r := public.maintenance_mark_on_it(t_rep); res := res || ('Pio on it: ' || (r->>'ok'));
  reset role;
  perform pg_temp.as_user(u_mark);
  r := public.maintenance_take_over(t_rep); res := res || ('Mark takes over: ' || (r->>'ok'));
  r := public.maintenance_close(t_rep, 'Replaced washer'); res := res || ('Mark closes without photo (photo optional): ' || (r->>'ok'));
  reset role;
  select status || '/' || coalesce(review_note, '') into pth from public.task where id = t_rep;
  res := res || ('repair task now: ' || pth);
  update public.task_type_setting set photo_on_close = 'required' where task_type = 'repair';
  -- a second repair, to test the photo-required refusal
  insert into public.task (task_type, title, acceptance_criteria, assigned_to, priority, source, status, facility_id, due_date)
    values ('walkthrough_item', 'Second repair', 'x', u_pio, 'normal', 'auto', 'pending', f1, current_date + 3) returning id into t_shop;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, task_id, resident_label) values (wid, i_rep, 'not_met', t_shop, 'second');
  insert into public.overseer_repair_state (task_id, answer_id) select t_shop, id from public.walkthrough_answer where task_id = t_shop;
  perform pg_temp.as_user(u_pio);
  r := public.maintenance_close(t_shop, 'done'); res := res || ('close w/o photo when required: ok=' || (r->>'ok') || ' ' || coalesce(r->>'error', ''));
  reset role;

  -- 24 hour escalation (dry run, then real, then repeat)
  r := public.overseer_repair_escalation_sweep(true, now() + interval '25 hours'); res := res || ('escalation dry run: ' || (r->>'repairs_escalated'));
  r := public.overseer_repair_escalation_sweep(false, now() + interval '25 hours'); res := res || ('escalation real: ' || (r->>'repairs_escalated'));
  r2 := public.overseer_repair_escalation_sweep(false, now() + interval '26 hours'); res := res || ('escalation again (idempotent, expect 0): ' || (r2->>'repairs_escalated'));
  select count(*) into n from public.system_alert where alert_type = 'walkthrough_repair_unacknowledged';
  res := res || ('unacknowledged alerts: ' || n);

  -- Home administrator switch is refused while off
  perform pg_temp.as_user(u_pio);
  r := public.overseer_route_repair_to_home_admin(t_shop); res := res || ('route to home admin while off: ok=' || (r->>'ok') || ' ' || (r->>'error'));
  reset role;

  -- practice: no tasks, no alerts, only the author
  select count(*) into n from public.task where task_type = 'walkthrough_item'; v_due := null;
  perform pg_temp.as_user(u_a);
  r := public.walkthrough_start(null, current_date, gen_random_uuid()); wp := (r->'walkthrough'->>'id')::uuid;
  res := res || ('practice start: ok=' || (r->>'ok'));
  perform public.walkthrough_stamp_arrival(wp, wp || '/' || gen_random_uuid() || '.jpg');
  perform public.walkthrough_stamp_departure(wp, wp || '/' || gen_random_uuid() || '.jpg');
  perform public.walkthrough_save_answers(wp, jsonb_build_array(jsonb_build_object('item_id', i_rep, 'status', 'not_met', 'urgent', true)));
  r := public.walkthrough_submit(wp); res := res || ('practice submit: practice=' || (r->>'practice') || ' tasks=' || (r->>'tasks_created'));
  reset role;
  res := res || ('walkthrough tasks before/after practice: ' || n || '/' || (select count(*) from public.task where task_type = 'walkthrough_item'));
  perform pg_temp.as_user(u_b);
  begin perform public.walkthrough_start(null, current_date, gen_random_uuid()); res := res || 'FAIL B practised without access'::text; exception when others then res := res || ('PASS B practice refused ' || sqlstate); end;
  begin perform public.walkthrough_get(wp); res := res || 'FAIL B read practice'::text; exception when others then res := res || ('PASS B read practice refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user(u_lead);
  begin perform public.walkthrough_get(wp); res := res || 'FAIL lead read practice'::text; exception when others then res := res || ('PASS lead read practice refused ' || sqlstate); end;
  reset role;

  -- grants
  -- a real platform admin may change a setting; a non-admin was refused above with 42501
  perform pg_temp.as_user(u_adm);
  r := public.overseer_portal_set_setting('route_to_home_admin_enabled', 'false'); res := res || ('admin changes a setting: ok=' || (r->>'ok'));
  reset role;
  perform pg_temp.as_user(u_a);
  begin perform public.overseer_portal_set_setting('route_to_home_admin_enabled', 'true'); res := res || 'FAIL non-admin changed setting'::text;
  exception when others then get stacked diagnostics pth = message_text; res := res || ('PASS non-admin refused: ' || sqlstate || ' / ' || pth); end;
  reset role;

  -- storage policies (insert into storage.objects as each real role)
  perform pg_temp.as_user(u_a); r := public.walkthrough_start(null, current_date, gen_random_uuid()); wd := (r->'walkthrough'->>'id')::uuid; reset role;
  perform pg_temp.as_user(u_a);
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wid || '/' || gen_random_uuid() || '.jpg'); res := res || 'FAIL A uploaded after submit'::text;
  exception when others then res := res || ('PASS A upload into a SUBMITTED walkthrough refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user(u_a);
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wd || '/' || gen_random_uuid() || '.jpg'); res := res || 'PASS overseer A uploads into her own walkthrough'::text;
  exception when others then res := res || ('FAIL A own upload refused ' || sqlstate || ' ' || sqlerrm); end;
  reset role;
  perform pg_temp.as_user(u_b);
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wd || '/' || gen_random_uuid() || '.jpg'); res := res || 'FAIL B uploaded into A walkthrough'::text;
  exception when others then res := res || ('PASS B upload into A walkthrough refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user(u_lead);
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wd || '/' || gen_random_uuid() || '.jpg'); res := res || 'FAIL lead uploaded into A walkthrough'::text;
  exception when others then res := res || ('PASS lead upload refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user(u_out);
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', t_shop || '/' || gen_random_uuid() || '.jpg'); res := res || 'FAIL outsider uploaded to a repair'::text;
  exception when others then res := res || ('PASS outsider upload to repair refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user(u_mark);
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', t_shop || '/' || gen_random_uuid() || '.jpg'); res := res || 'PASS Maintenance member uploads a repair photo'::text;
  exception when others then res := res || ('FAIL Maintenance upload refused ' || sqlstate || ' ' || sqlerrm); end;
  begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wid || '/' || gen_random_uuid() || '.jpg'); res := res || 'FAIL Maintenance uploaded into a walkthrough'::text;
  exception when others then res := res || ('PASS Maintenance upload into a walkthrough folder refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user(u_a); select count(*) into n from storage.objects where bucket_id = 'walkthrough-photos'; reset role; res := res || ('A reads photos: ' || n);
  perform pg_temp.as_user(u_b); select count(*) into n from storage.objects where bucket_id = 'walkthrough-photos'; reset role; res := res || ('B reads photos (expect 0): ' || n);
  perform pg_temp.as_user(u_out); select count(*) into n from storage.objects where bucket_id = 'walkthrough-photos'; reset role; res := res || ('outsider reads photos (expect 0): ' || n);
  perform pg_temp.as_user(u_lead); select count(*) into n from storage.objects where bucket_id = 'walkthrough-photos'; reset role; res := res || ('leadership reads photos: ' || n);
  perform pg_temp.as_user(u_mark); select count(*) into n from storage.objects where bucket_id = 'walkthrough-photos'; reset role; res := res || ('Maintenance reads photos: ' || n);

  res := res || ('anon can run walkthrough_submit: ' || has_function_privilege('anon', 'public.walkthrough_submit(uuid)', 'execute'));
  res := res || ('anon can run overseer_today: ' || has_function_privilege('anon', 'public.overseer_today(uuid)', 'execute'));
  res := res || ('authenticated can run overseer__role (internal): ' || has_function_privilege('authenticated', 'public.overseer__role()', 'execute'));
  res := res || ('authenticated select on walkthrough table: ' || has_table_privilege('authenticated', 'public.walkthrough', 'select'));
  res := res || ('anon select on walkthrough_answer: ' || has_table_privilege('anon', 'public.walkthrough_answer', 'select'));
  res := res || ('bucket public flag: ' || (select public::text from storage.buckets where id = 'walkthrough-photos'));

  raise exception E'RESULTS\n%', array_to_string(res, E'\n');
end $test$;
