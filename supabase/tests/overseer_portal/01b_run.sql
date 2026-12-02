do $test$
declare
  res text[] := '{}';
  u_adm uuid; u_a uuid; u_b uuid; u_lead uuid; u_pio uuid; u_mark uuid; u_out uuid; u_comp uuid;
  f1 uuid; f2 uuid; r1 uuid; r2 uuid;
  i_rep uuid; i_shop uuid; i_clean uuid; i_mar uuid; i_safe uuid;
  wid uuid; wd uuid; wp uuid; r jsonb; r2j jsonb; n int; t_rep uuid; t_shop uuid; t_mar uuid; ncontact uuid;
  wkey uuid := gen_random_uuid(); pth text; v_thu date; v1 text; v2 text; lbl2 text; c1 bigint; c2 bigint; c3 bigint; lbl text; u uuid; cnt bigint; ms int; t0 timestamptz;
begin
  select uid into u_adm from tu where label='adm'; select uid into u_a from tu where label='A'; select uid into u_b from tu where label='B';
  select uid into u_lead from tu where label='lead'; select uid into u_pio from tu where label='pio'; select uid into u_mark from tu where label='mark';
  select uid into u_out from tu where label='out'; select uid into u_comp from tu where label='comp';
  select v into f1 from tmeta where k='f1'; select v into f2 from tmeta where k='f2'; select v into r1 from tmeta where k='r1'; select v into r2 from tmeta where k='r2';
  select v into i_rep from tmeta where k='i_rep'; select v into i_shop from tmeta where k='i_shop'; select v into i_clean from tmeta where k='i_clean'; select v into i_mar from tmeta where k='i_mar'; select v into i_safe from tmeta where k='i_safe';
  -- every test user's real role
  for lbl, v1 in select t.label, coalesce((select string_agg(fa.assigned_role, ',') from public.functional_assignment fa where lower(fa.user_email)=lower(t.email)), 'none (platform admin account)') from tu t order by 1 loop
    res := res || ('TEST USER ' || lbl || ': functional role=' || v1 || '; platform role=' || coalesce((select role from public.user_profile where id=(select uid from tu where label=lbl)), '?') || '; tab grants=' || coalesce((select jsonb_array_length(tab_access) from public.user_profile where id=(select uid from tu where label=lbl)), 0));
  end loop;
  res := res || ('LIVE setting portal_opens_on = ' || (select v from tt where k='live.opens_on') || ' -> the Submit-closed message would read: Submit opens ' || to_char((select v from tt where k='live.opens_on')::date, 'FMDay Mon FMDD') || '. Your answers are saved as a draft.');
  perform pg_temp.as_user(u_a); r := public.overseer_portal_my_access(); reset role;
  res := res || ('access A: overseer=' || (r->>'is_overseer') || ' homes=' || jsonb_array_length(r->'homes') || ' open=' || (r->>'portal_open'));
  perform pg_temp.as_user(u_lead); r := public.overseer_portal_my_access(); reset role;
  res := res || ('access lead: leadership=' || (r->>'is_leadership') || ' homes=' || jsonb_array_length(r->'homes'));
  perform pg_temp.as_user(u_out); r := public.overseer_portal_my_access(); reset role;
  res := res || ('access outsider: overseer=' || (r->>'is_overseer') || ' lead=' || (r->>'is_leadership') || ' homes=' || jsonb_array_length(r->'homes'));

  -- A starts a walkthrough; the same key returns the same one
  perform pg_temp.as_user(u_a);
  r := public.walkthrough_start(f1, current_date, wkey); wid := (r->'walkthrough'->>'id')::uuid;
  r2j := public.walkthrough_start(f1, current_date, wkey);
  res := res || ('start: same id on repeat=' || ((r2j->'walkthrough'->>'id')::uuid = wid));
  r2j := public.walkthrough_start(f1, current_date, gen_random_uuid());
  res := res || ('start: second walkthrough same week returns first=' || ((r2j->'walkthrough'->>'id')::uuid = wid));
  -- submit before arrival is refused
  r2j := public.walkthrough_submit(wid);
  res := res || ('submit before arrival: ok=' || (r2j->>'ok') || ' ' || coalesce(r2j->>'error', ''));
  pth := wid || '/' || gen_random_uuid() || '.jpg';
  r := public.walkthrough_stamp_arrival(wid, pth);
  res := res || ('arrival stamped by server clock: ' || (r->>'arrival_at') || ' ok=' || (r->>'ok'));
  r2j := public.walkthrough_stamp_arrival(wid, wid || '/' || gen_random_uuid() || '.jpg');
  res := res || ('arrival second stamp keeps first: ' || ((r2j->>'arrival_at') = (r->>'arrival_at')));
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
  r2j := public.walkthrough_submit(wid); reset role;
  res := res || ('submit again: already=' || (r2j->>'already_submitted') || ' new tasks=' || (r2j->>'tasks_created'));
  select count(*) into n from public.task where task_type = 'walkthrough_item';
  res := res || ('walkthrough tasks total after double submit (expect 4): ' || n);
  select count(*) into n from public.system_alert where alert_type = 'walkthrough_urgent' and resolved_at is null;
  res := res || ('urgent alerts open: ' || n);
  select count(*) into n from public.overseer_urgent_outbox;
  select string_agg(distinct recipient_user_id::text, ',') into pth from public.overseer_urgent_outbox;
  res := res || ('urgent outbox rows: ' || n || ' distinct people: ' || (select count(distinct recipient_user_id) from public.overseer_urgent_outbox) || ' Pio rows: ' || (select count(*) from public.overseer_urgent_outbox where recipient_user_id = u_pio));
  for lbl in select 'OUTBOX recipient: ' || coalesce((select 'test user ' || t.label from tu t where t.uid = o.recipient_user_id), (select btrim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')) from public.user_profile up where up.id = o.recipient_user_id)) || ' | their role in this run: ' || coalesce((select string_agg(fa.assigned_role, ',') from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email) where up.id = o.recipient_user_id), 'none') || ' | Maintenance member: ' || exists (select 1 from public.maintenance_group_member m where m.user_id = o.recipient_user_id) from public.overseer_urgent_outbox o order by 1 loop res := res || lbl; end loop;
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
  perform set_config('request.jwt.claims', '{}', true);   -- the scheduled job / service role has NO signed-in user; the last as_user claim must not leak into this call
  r := public.overseer_repair_escalation_sweep(true, now() + interval '25 hours'); res := res || ('escalation dry run: ' || (r->>'repairs_escalated'));
  r := public.overseer_repair_escalation_sweep(false, now() + interval '25 hours'); res := res || ('escalation real: ' || (r->>'repairs_escalated'));
  r2j := public.overseer_repair_escalation_sweep(false, now() + interval '26 hours'); res := res || ('escalation again (idempotent, expect 0): ' || (r2j->>'repairs_escalated'));
  select count(*) into n from public.system_alert where alert_type = 'walkthrough_repair_unacknowledged';
  res := res || ('unacknowledged alerts: ' || n);

  -- Home administrator switch is refused while off
  perform pg_temp.as_user(u_pio);
  r := public.overseer_route_repair_to_home_admin(t_shop); res := res || ('route to home admin while off: ok=' || (r->>'ok') || ' ' || (r->>'error'));
  reset role;

  -- practice: no tasks, no alerts, only the author
  select count(*) into n from public.task where task_type = 'walkthrough_item';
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

  -- ===================== migration 2: home-scoped resident access =====================
  foreach lbl in array array['lead','comp','out','A','B'] loop
    select uid into u from tu where label = lbl;
    v1 := (select v from tt where k='before.'||lbl||'.contacts'); v2 := (select v from tt where k='before.'||lbl||'.transport'); lbl2 := (select v from tt where k='before.'||lbl||'.lic602');
    perform pg_temp.as_user(u);
    c1 := (select count(*) from public.resident_contact); c2 := (select count(*) from public.resident_transportation); c3 := (select count(*) from public.lic602_record);
    reset role;
    res := res || ('READABLE after migration 2, seat ' || lbl || ': contacts before=' || v1 || ' after=' || c1 || ' | transport before=' || v2 || ' after=' || c2 || ' | lic602 before=' || lbl2 || ' after=' || c3);
  end loop;
  -- A adds and edits for a resident in her own home; cannot delete
  perform pg_temp.as_user(u_a);
  begin insert into public.resident_contact (resident_id) values (r1) returning id into ncontact; res := res || 'PASS A adds a contact for a resident in her home'::text;
  exception when others then res := res || ('FAIL A add contact ' || sqlstate || ' ' || sqlerrm); end;
  begin update public.resident_contact set resident_id = r1 where id = ncontact; get diagnostics n = row_count; res := res || ('A edits that contact: rows=' || n);
  exception when others then res := res || ('FAIL A edit contact ' || sqlstate); end;
  begin delete from public.resident_contact where id = ncontact; get diagnostics n = row_count; res := res || ('A deletes that contact: rows deleted=' || n || ' (0 expected: no delete policy)');
  exception when others then res := res || ('PASS A delete refused ' || sqlstate); end;
  begin insert into public.lic602_record (resident_id, expiration_date) values (r1::text, current_date + 365); res := res || 'PASS A adds a LIC 602 record for her resident'::text;
  exception when others then res := res || ('FAIL A add lic602 ' || sqlstate || ' ' || sqlerrm); end;
  begin insert into public.resident_transportation (resident_id) values (r1); res := res || 'PASS A adds a transportation row for her resident'::text;
  exception when others then res := res || ('FAIL A add transport ' || sqlstate || ' ' || sqlerrm); end;
  begin insert into public.resident_contact (resident_id) values (r2); res := res || 'FAIL A added a contact for a resident in ANOTHER home'::text;
  exception when others then res := res || ('PASS A add contact for another home refused ' || sqlstate); end;
  reset role;
  select count(*) into cnt from public.resident_contact where id = ncontact;
  res := res || ('contact still exists after the overseer delete attempt (expect 1): ' || cnt);
  -- second overseer B cannot see or touch A's resident
  perform pg_temp.as_user(u_b);
  res := res || ('B reads contacts of A''s resident (expect 0): ' || (select count(*) from public.resident_contact where resident_id = r1));
  res := res || ('B reads lic602 of A''s resident (expect 0): ' || (select count(*) from public.lic602_record where resident_id = r1::text));
  res := res || ('B reads transportation of A''s resident (expect 0): ' || (select count(*) from public.resident_transportation where resident_id = r1));
  begin insert into public.resident_contact (resident_id) values (r1); res := res || 'FAIL B added a contact in A home'::text;
  exception when others then res := res || ('PASS B add contact in A home refused ' || sqlstate); end;
  begin update public.lic602_record set expiration_date = current_date where resident_id = r1::text; get diagnostics n = row_count; res := res || ('B updates A''s lic602: rows=' || n || ' (0 expected)');
  exception when others then res := res || ('PASS B update refused ' || sqlstate); end;
  reset role;
  -- the caregiver and leadership seats see exactly what they saw before (compared in the READABLE lines above)
  perform pg_temp.as_user(u_out);
  begin insert into public.resident_contact (resident_id) values (r1); res := res || 'FAIL caregiver added a contact (was refused before)'::text;
  exception when others then res := res || ('PASS caregiver add contact still refused ' || sqlstate); end;
  reset role;

  -- ===================== MAR audit =====================
  perform pg_temp.as_user(u_out);   -- a caregiver saves a medication and a dose
  insert into public.medication (resident_id) values (r1);
  update public.medication set resident_id = r1 where resident_id = r1;
  reset role;
  perform pg_temp.as_user(u_a);     -- an overseer edits a medication
  update public.medication set resident_id = r1 where resident_id = r1;
  reset role;
  res := res || ('MAR audit rows for r1 so far: ' || (select count(*) from public.medication_audit where resident_id = r1));
  for lbl in select 'AUDIT ' || a.action || ' on ' || a.table_name || ' by effective=' || coalesce((select label from tu where uid = a.actor_id), a.actor_id::text, 'null') || ' real=' || coalesce((select label from tu where uid = a.real_actor_id), a.real_actor_id::text, 'null') || ' at ' || to_char(a.acted_at, 'HH24:MI:SS') from public.medication_audit a where a.resident_id = r1 order by a.acted_at, a.action loop res := res || lbl; end loop;
  perform pg_temp.as_user(u_out); res := res || ('caregiver can read the audit (expect 0 rows): ' || (select count(*) from public.medication_audit)); reset role;
  perform pg_temp.as_user(u_comp); res := res || ('compliance_manager can read the audit: ' || (select count(*) from public.medication_audit)); reset role;
  perform pg_temp.as_user(u_out);
  begin update public.medication_audit set action = 'update'; res := res || 'FAIL caregiver changed the audit'::text; exception when others then res := res || ('PASS caregiver cannot change the audit ' || sqlstate); end;
  reset role;
  begin update public.medication_audit set action = 'update'; res := res || 'FAIL table owner changed the audit'::text; exception when others then res := res || ('PASS even the owner cannot change the audit ' || sqlstate); end;
  -- (a) an audit failure must not block a save
  alter table public.medication_audit add constraint force_fail check (false) not valid;
  perform pg_temp.as_user(u_out);
  begin insert into public.medication (resident_id) values (r1); res := res || 'PASS caregiver medication save succeeded while the audit write was failing (a warning was raised)'::text;
  exception when others then res := res || ('FAIL a failing audit blocked the save ' || sqlstate); end;
  reset role;
  res := res || ('failed audit writes recorded in medication_audit_failure (expect 1): ' || (select count(*) from public.medication_audit_failure) || ' | last: ' || coalesce((select to_char(failed_at, 'HH24:MI:SS') || ' ' || error_state || ' ' || left(error_message, 70) from public.medication_audit_failure order by failed_at desc limit 1), 'none'));
  alter table public.medication_audit drop constraint force_fail;
  -- (b) timing: 300 caregiver saves with the audit trigger off, then on
  alter table public.medication disable trigger trg_medication_audit_write;
  perform pg_temp.as_user(u_out); t0 := clock_timestamp();
  for n in 1..300 loop insert into public.medication (resident_id) values (r1); end loop;
  ms := (extract(epoch from clock_timestamp() - t0) * 1000)::int; reset role;
  res := res || ('300 caregiver medication saves, audit OFF (as before): ' || ms || ' ms');
  alter table public.medication enable trigger trg_medication_audit_write;
  cnt := (select count(*) from public.medication_audit where resident_id = r1);
  perform pg_temp.as_user(u_out); t0 := clock_timestamp();
  for n in 1..300 loop insert into public.medication (resident_id) values (r1); end loop;
  ms := (extract(epoch from clock_timestamp() - t0) * 1000)::int; reset role;
  res := res || ('300 caregiver medication saves, audit ON: ' || ms || ' ms');
  res := res || ('audit rows written by that last batch: ' || ((select count(*) from public.medication_audit where resident_id = r1) - cnt) || ' (expect 300)');

  res := res || ('anon can run walkthrough_submit: ' || has_function_privilege('anon', 'public.walkthrough_submit(uuid)', 'execute'));
  res := res || ('anon can run overseer_today: ' || has_function_privilege('anon', 'public.overseer_today(uuid)', 'execute'));
  res := res || ('authenticated can run overseer__role (internal): ' || has_function_privilege('authenticated', 'public.overseer__role()', 'execute'));
  res := res || ('authenticated select on walkthrough table: ' || has_table_privilege('authenticated', 'public.walkthrough', 'select'));
  res := res || ('anon select on walkthrough_answer: ' || has_table_privilege('anon', 'public.walkthrough_answer', 'select'));
  res := res || ('bucket public flag: ' || (select public::text from storage.buckets where id = 'walkthrough-photos'));

  insert into tt values ('res1', array_to_string(res, E'\n'));
end $test$;
