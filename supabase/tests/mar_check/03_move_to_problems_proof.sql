-- THE CONVERTED DATA, ON A REAL DATABASE. "Move to problems" is a screen change only: no migration, no server function
-- touched. What this proves is that the payload the changed screen sends -- the two running-low rows of Troy's screenshot
-- case re-sent as MAR5 problem rows at 1 and 0 days of supply, and NO notice rows -- makes exactly the tasks and the one
-- alert the owner was promised, and makes no order task.
--   Runs inside a transaction that ALWAYS ends in RAISE EXCEPTION, so nothing persists. The report is the exception text.
create temp table mv_res (n serial primary key, ok boolean, name text, detail text);
create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void language sql as
  $$ insert into mv_res (ok, name, detail) values (coalesce(p_ok, false), p_name, p_detail) $$;
create or replace function pg_temp.callas(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin execute p_sql into r; exception when others then reset role; return jsonb_build_object('err', sqlstate, 'msg', sqlerrm); end;
  reset role;
  return coalesce(r, '{}'::jsonb);
end $$;

do $proof$
declare
  ids uuid[]; ems text[]; ov uuid; lead uuid; f1 uuid; f2 uuid; rm uuid; bd uuid; ra uuid; rb uuid; rc uuid;
  mon date; today date; r jsonb; chk uuid; payload jsonb; n int; alerts int;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at, id limit 2) s;
  ov := ids[1]; lead := ids[2];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values (ems[1], 'home_overseer'), (ems[2], 'home_director');

  insert into public.facility (name, llc_id, home_number, facility_type, status)
    select '#9903 move-to-problems proof home', (select llc_id from public.facility limit 1), '9903', 'main', 'active' returning id into f1;
  delete from public.user_facility_access where user_id = any (ids);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (ov, ems[1], f1);
  insert into public.facility (name, llc_id, home_number, facility_type, status)
    select '#9904 move-to-problems proof home two', (select llc_id from public.facility where id <> f1 limit 1), '9904', 'main', 'active' returning id into f2;
  insert into public.user_facility_access (user_id, user_email, facility_id) values (ov, ems[1], f2);
  insert into public.room (facility_id, room_number) values (f1, 'MV-T') returning id into rm;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
    values ('Alder', 'Movecase', date '1930-02-11', 'mv-proof-Alder', 'active') returning id into ra;
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
    values ('Birch', 'Movecase', date '1932-07-23', 'mv-proof-Birch', 'active') returning id into rb;
  insert into public.bed (room_id, bed_label) values (rm, 'MV-1') returning id into bd;
  insert into public.assignment (resident_id, bed_id, start_date, status) values (ra, bd, current_date, 'active');
  insert into public.bed (room_id, bed_label) values (rm, 'MV-2') returning id into bd;
  insert into public.assignment (resident_id, bed_id, start_date, status) values (rb, bd, current_date, 'active');
  insert into public.resident (first_name, last_name, date_of_birth, resident_match_key, status)
    values ('Cedar', 'Movecase', date '1934-11-05', 'mv-proof-Cedar', 'active') returning id into rc;
  insert into public.room (facility_id, room_number) values (f2, 'MV-T') returning id into rm;
  insert into public.bed (room_id, bed_label) values (rm, 'MV-3') returning id into bd;
  insert into public.assignment (resident_id, bed_id, start_date, status) values (rc, bd, current_date, 'active');

  today := public.overseer__today(); mon := public.overseer__week_start(today);
  insert into public.overseer_rule (key, value) values ('rhythm.mar_check', jsonb_build_object('weekday', 3, 'window_start_weekday', 1, 'holiday_shift', 'next', 'late1', 1, 'late2', 2))
    on conflict (key) do update set value = excluded.value;
  insert into public.overseer_rule (key, value) values ('mar_check_first_week', to_jsonb((mon - 14)::text))
    on conflict (key) do update set value = excluded.value;

  r := pg_temp.callas(ov, format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  chk := (r->'mar_check'->>'id')::uuid;
  perform pg_temp.chk('a MAR check opens for the overseer''s own home', chk is not null, coalesce(r->>'msg', ''));

  -- ================================================================================================================
  -- 1. THE SCREEN BEFORE THE CHANGE: a Yes resident carrying the two rows as NOTICES at 1 and 0 days.
  --    The database refuses it, which is why the rows could never be saved and no task could ever come from them.
  -- ================================================================================================================
  payload := jsonb_build_array(
    jsonb_build_object('resident_id', ra, 'status', 'met', 'notices', jsonb_build_array(
      jsonb_build_object('medication_name', 'Metformin', 'days', 1, 'order_now', true),
      jsonb_build_object('medication_name', 'Lisinopril', 'days', 0, 'order_now', false))),
    jsonb_build_object('resident_id', rb, 'status', 'met', 'notices', '[]'::jsonb));
  r := pg_temp.callas(ov, format('select public.mar_check_save(%L, %L::jsonb)', chk, payload::text));
  perform pg_temp.chk('BEFORE: the same rows sent as notices are refused by the database, so nothing could be saved or created',
    (r->>'ok') = 'false' and r->>'error' like 'A notice is for 15 to 21 days%', coalesce(r->>'error', r->>'msg', r::text));
  select count(*) into n from public.mar_check_notice where mar_check_id = chk;
  perform pg_temp.chk('BEFORE: no notice row was stored', n = 0, 'rows=' || n);

  -- ================================================================================================================
  -- 2. THE CONVERTED DATA: exactly what the changed screen sends after one tap on each row.
  -- ================================================================================================================
  payload := jsonb_build_array(
    jsonb_build_object('resident_id', ra, 'status', 'needs_attention',
      'issues', jsonb_build_array(
        jsonb_build_object('item_code', 'MAR5', 'medication_name', 'Metformin', 'days', 1, 'note', 'Order it now was ticked.'),
        jsonb_build_object('item_code', 'MAR5', 'medication_name', 'Lisinopril', 'days', 0)),
      'notices', '[]'::jsonb),
    jsonb_build_object('resident_id', rb, 'status', 'met', 'notices', '[]'::jsonb));
  r := pg_temp.callas(ov, format('select public.mar_check_save(%L, %L::jsonb)', chk, payload::text));
  perform pg_temp.chk('AFTER: the converted data saves', (r->>'ok') = 'true', coalesce(r->>'error', r->>'msg', r::text));

  select count(*) into n from public.mar_check_issue where mar_check_id = chk and resident_id = ra;
  perform pg_temp.chk('AFTER: two problem rows are stored for her, and no more', n = 2, 'rows=' || n);
  select count(*) into n from public.mar_check_issue where mar_check_id = chk and resident_id = ra and urgent
    and item_code = 'MAR5' and days_left in (0, 1) and medication_name in ('Metformin', 'Lisinopril');
  perform pg_temp.chk('AFTER: both carry the SAME medication name and days, and both are urgent (7 or fewer)', n = 2, 'urgent rows=' || n);
  select count(*) into n from public.mar_check_notice where mar_check_id = chk;
  perform pg_temp.chk('AFTER: no notice row is stored, so no order task can come from one', n = 0, 'rows=' || n);
  select status into r from (select to_jsonb(m.status) status from public.mar_check_resident m where m.mar_check_id = chk and m.resident_id = ra) s;
  perform pg_temp.chk('AFTER: the answer the database stores is No (an urgent supply row forces it)', r::text = '"not_met"', r::text);
  select note into strict r from (select to_jsonb(i.note) note from public.mar_check_issue i where i.mar_check_id = chk and i.resident_id = ra and i.medication_name = 'Metformin') s;
  perform pg_temp.chk('AFTER: the Order it now tick survives as the row''s note', r::text = '"Order it now was ticked."', r::text);

  -- ================================================================================================================
  -- 3. SUBMIT: the real mar_check_submit, on the converted data.
  -- ================================================================================================================
  select count(*) into n from public.task where task_type = 'mar_check_item';
  r := pg_temp.callas(ov, format('select public.mar_check_submit(%L)', chk));
  perform pg_temp.chk('submit succeeds', (r->>'ok') = 'true', coalesce(r->>'error', r->>'msg', r::text));
  perform pg_temp.chk('submit reports 2 tasks created, 2 urgent, 1 alert, 0 order tasks',
    (r->>'tasks_created') = '2' and (r->>'urgent_issues') = '2' and (r->>'urgent_alerts') = '1' and (r->>'order_tasks_created') = '0',
    'tasks=' || (r->>'tasks_created') || ' urgent=' || (r->>'urgent_issues') || ' alerts=' || (r->>'urgent_alerts') || ' orders=' || (r->>'order_tasks_created'));

  select count(*) into n from public.task tk
   where tk.task_type = 'mar_check_item' and tk.facility_id = f1 and tk.assigned_to = ov and tk.priority = 'high'
     and tk.due_date = today and tk.status = 'pending' and tk.source = 'auto';
  perform pg_temp.chk('each urgent problem row made ONE high-priority task, for the overseer, due today', n = 2, 'high tasks=' || n);
  select count(*) into n from public.task tk where tk.task_type = 'mar_check_item' and tk.facility_id = f1 and tk.priority <> 'high';
  perform pg_temp.chk('no task of any other priority was made (no order task, no normal task)', n = 0, 'other tasks=' || n);
  select count(*) into n from public.task tk where tk.task_type = 'mar_check_item' and tk.facility_id = f1 and tk.title = 'MAR check: Order it now';
  perform pg_temp.chk('no "Order it now" task exists: the tick made no task, and none was duplicated', n = 0, 'order tasks=' || n);
  select count(*) into n from public.mar_check_issue i where i.mar_check_id = chk and i.task_id is null;
  perform pg_temp.chk('every stored problem row is linked to its own task (one task per row, never two)', n = 0, 'unlinked rows=' || n);
  select count(distinct task_id) into n from public.mar_check_issue where mar_check_id = chk;
  perform pg_temp.chk('the two rows point at two DIFFERENT tasks', n = 2, 'distinct task ids=' || n);

  select count(*) into alerts from public.system_alert a
   where a.alert_domain = 'mar_check' and a.alert_type = 'mar_check_urgent' and a.facility_id = f1 and a.resolved_at is null;
  perform pg_temp.chk('exactly ONE critical alert was written for the home', alerts = 1, 'alerts=' || alerts);
  select count(*) into n from public.system_alert a
   where a.alert_domain = 'mar_check' and a.facility_id = f1 and a.severity = 'critical' and a.assigned_role = 'home_director'
     and a.description not like '%Metformin%' and a.description not like '%Lisinopril%' and a.description not like '%Alder%'
     and a.title not like '%Metformin%' and a.title not like '%Alder%';
  perform pg_temp.chk('the alert is critical, for the home director, and names no resident or medication', n = 1, 'rows=' || n);

  -- the description of each task carries the medication and the resident (that is where names are allowed)
  select count(*) into n from public.task tk
   where tk.task_type = 'mar_check_item' and tk.facility_id = f1
     and tk.description like '%Medication: %' and tk.description like '%Resident: Alder Movecase%'
     and tk.description like '%days of supply left%' and tk.description like '%URGENT:%';
  perform pg_temp.chk('each task names the resident and the medication in its description', n = 2, 'rows=' || n);
  select count(*) into n from public.task tk where tk.task_type = 'mar_check_item' and tk.facility_id = f1 and tk.title like '%Alder%';
  perform pg_temp.chk('no task TITLE carries a name (the reminder emails are built from the title)', n = 0, 'rows=' || n);

  -- a second submit creates nothing
  r := pg_temp.callas(ov, format('select public.mar_check_submit(%L)', chk));
  perform pg_temp.chk('a second submit makes nothing', (r->>'already_submitted') = 'true' and (r->>'tasks_created') = '0', r::text);
  select count(*) into n from public.task where task_type = 'mar_check_item' and facility_id = f1;
  perform pg_temp.chk('still exactly 2 tasks for this home after the second submit', n = 2, 'tasks=' || n);

  -- ================================================================================================================
  -- 4. A REAL NOTICE IS UNTOUCHED: 18 days, ticked, in a SECOND home -> one NORMAL order task, due Thursday, no alert.
  -- ================================================================================================================
  r := pg_temp.callas(ov, format('select public.mar_check_start(%L, %L, %L)', f2, mon, gen_random_uuid()));
  chk := (r->'mar_check'->>'id')::uuid;
  perform pg_temp.chk('a check opens for the second home', chk is not null, coalesce(r->>'error', r->>'msg', r::text));
  payload := jsonb_build_array(
    jsonb_build_object('resident_id', rc, 'status', 'met', 'notices', jsonb_build_array(
      jsonb_build_object('medication_name', 'Warfarin', 'days', 18, 'order_now', true))));
  r := pg_temp.callas(ov, format('select public.mar_check_save(%L, %L::jsonb)', chk, payload::text));
  perform pg_temp.chk('a 15 to 21 day notice still saves exactly as it did', (r->>'ok') = 'true', coalesce(r->>'error', r->>'msg', r::text));
  r := pg_temp.callas(ov, format('select public.mar_check_submit(%L)', chk));
  perform pg_temp.chk('it makes ONE order task and NO problem task and NO alert',
    (r->>'order_tasks_created') = '1' and (r->>'tasks_created') = '0' and (r->>'urgent_alerts') = '0', r::text);
  select count(*) into n from public.task tk
   where tk.task_type = 'mar_check_item' and tk.facility_id = f2 and tk.title = 'MAR check: Order it now'
     and tk.priority = 'normal' and tk.assigned_to = ov and tk.due_date = public.overseer__mc_order_due(mon, today);
  perform pg_temp.chk('the order task is normal priority, for the overseer, due the Thursday rule''s date', n = 1, 'rows=' || n);
  select count(*) into n from public.task tk where tk.task_type = 'mar_check_item' and tk.facility_id = f2;
  perform pg_temp.chk('the second home has exactly one task, the order task', n = 1, 'tasks=' || n);
  select count(*) into alerts from public.system_alert a where a.alert_domain = 'mar_check' and a.facility_id = f2 and a.resolved_at is null;
  perform pg_temp.chk('the notice wrote no alert at all', alerts = 0, 'alerts=' || alerts);
  select count(*) into alerts from public.system_alert a where a.alert_domain = 'mar_check' and a.facility_id = f1 and a.resolved_at is null;
  perform pg_temp.chk('the first home still has exactly its one alert', alerts = 1, 'alerts=' || alerts);

  -- the report, then undo everything
  declare txt text; p int; f int;
  begin
    select count(*) filter (where ok), count(*) filter (where not ok) into p, f from mv_res;
    select string_agg(case when ok then 'PASS ' else 'FAIL ' end || name || case when coalesce(detail, '') = '' then '' else '  [' || detail || ']' end, E'\n' order by mv_res.n)
      into txt from mv_res;
    raise exception E'\n%\nRESULT: % PASS, % FAIL', txt, p, f;
  end;
end $proof$;
