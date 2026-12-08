-- MAR check (S7): ROLLED-BACK proof for the LIVE database, by real role.
-- THIS IS PROVEN WHEN: on live, inside one transaction that always ends in RAISE EXCEPTION, with the S1 rules migration and the MAR migration
-- applied inside that same transaction (neither is applied to live), the real logins show that
--   (a) the five mar_check tables are closed (row security on, no policy, no grant to anon / signed-in / PUBLIC) and every internal helper is not callable by anon or signed-in logins,
--   (b) accountant, home admin, caregiver, anon and an overseer who does NOT hold the home are refused (42501) on start / save / submit / home_residents / get,
--   (c) the roster snapshot holds exactly the CRM residents of the home, and the list of checks has 11 rows, and one resident can carry all 11 as problems,
--   (d) submit creates exactly one task per ticked problem (13 in this run) plus one "Order it now" task, ALL assigned to the overseer, source auto,
--       and every problem task is due the SAME Pacific day the check is submitted; ONE critical alert with no resident or medication name in it,
--   (e) a second submit creates nothing, a Practice check creates nothing, a refused or incomplete submit creates nothing, and a browser cannot edit or delete a MAR task,
--   (f) leadership can read the check but never write it, and
--   (g) nothing is left behind after the rollback (separate read-only selects before and after).
-- Run as ONE batch built by guard_build.py (commit guard, timeouts, md5 of every segment checked inside the database):
--   segments in order: s1 = overseer rules migration, mar = this PR's migration (ASCII-folded), proof = this file. Never apply_migration, never commit.
-- Pure SQL, no transaction statement. Results come back in the exception text. It prints no resident name, no medication and no email.
-- The rule dates are set INSIDE the transaction so the run works on any day: first MAR week = this week, window opens Monday. The real defaults
-- (first week 2026-12-07, opens Tuesday) are proven by the local proof (01b_proof.sql), not here.
-- One in-transaction insert gives a login with no role row a caregiver role row; one gives the overseer Practice access. No row is updated or deleted
-- except the two overseer_rule rows that exist only inside this transaction.

create schema proof_t;
create table proof_t.r (n serial primary key, label text not null, status text not null, detail text);
create table proof_t.seat (role text primary key, uid uuid not null, email text not null, is_admin boolean not null default false);
create table proof_t.pick (o uuid, home uuid, o2 uuid, w date, cid uuid, r1 uuid, r2 uuid, r3 uuid, n_roster int);

create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

create function proof_t.as_user(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true),
         set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true)
$$;

create function proof_t.try(p_uid uuid, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare v text; st text;
begin
  perform proof_t.as_user(p_uid);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v;
    execute 'reset role';
    return 'ok:' || coalesce(v, '');
  exception when others then
    get stacked diagnostics st = returned_sqlstate;
    execute 'reset role';
    return 'err:' || st;
  end;
end $$;

-- ------------------------------------------------------------------------------------------------------------------ setup
insert into proof_t.pick (o, home, n_roster)
select s.id, s.home, s.n from (
  select up.id, f.id home,
         (select count(*) from public.overseer__mc_home_roster(f.id) h where not public.overseer__mc_on_hold(h.id)) n
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
    join public.user_facility_access u on (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
    join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
   where coalesce(up.is_active, false)) s
 where s.n >= 3 order by s.n, s.id, s.home limit 1;

do $fx$
declare p proof_t.pick; v_uid uuid; v_email text;
begin
  select * into p from proof_t.pick;
  if p.o is null then raise exception 'FIXTURE: no overseer has a home with 3 or more residents not on hold. Nothing was checked.'; end if;
  update proof_t.pick set w = date_trunc('week', public.overseer__today()::timestamp)::date;
  update proof_t.pick set o2 = (select up.id from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
     where coalesce(up.is_active, false) and up.id <> p.o
       and not exists (select 1 from public.user_facility_access u where u.facility_id = p.home and (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email)))
     order by up.id limit 1);
  insert into proof_t.seat (role, uid, email) select 'home_overseer', up.id, up.email from public.user_profile up where up.id = p.o;
  insert into proof_t.seat (role, uid, email) select 'overseer_other', up.id, up.email from public.user_profile up, proof_t.pick k where up.id = k.o2;
  insert into proof_t.seat (role, uid, email)
  select r.role, s.id, s.email
    from (values ('compliance_manager'), ('home_director'), ('executive_director'), ('accounting_manager'), ('home_admin'), ('app_manager')) r(role)
    cross join lateral (
      select up.id, up.email from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where fa.assigned_role = r.role and coalesce(up.is_active, false) and up.email is not null
       order by (up.role = 'admin'), up.created_at, up.id limit 1) s;
  select up.id, up.email into v_uid, v_email from public.user_profile up
   where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin'
     and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email))
   order by up.created_at, up.id limit 1;
  if v_uid is null then raise exception 'FIXTURE: no active login without a role row exists to borrow as the caregiver. Nothing was checked.'; end if;
  insert into public.functional_assignment (user_email, assigned_role) values (v_email, 'caregiver');
  insert into proof_t.seat (role, uid, email) values ('caregiver', v_uid, v_email);
  -- rules set INSIDE this transaction only: this week is the first MAR week, and the window opens Monday
  update public.overseer_rule set value = to_jsonb((select w::text from proof_t.pick)) where key = 'mar_check_first_week';
  update public.overseer_rule set value = jsonb_set(value, '{window_start_weekday}', '1'::jsonb) where key = 'rhythm.mar_check';
  insert into public.overseer_practice_access (user_id) select o from proof_t.pick;
end $fx$;

do $adm$
declare s record; v text;
begin
  for s in select * from proof_t.seat loop
    v := proof_t.try(s.uid, 'select public.is_role_admin()::text');
    update proof_t.seat set is_admin = (v = 'ok:true') where role = s.role;
  end loop;
end $adm$;

-- ------------------------------------------------------------------------------------------------------------------ proof
do $proof$
declare
  s record; p proof_t.pick; v text; j jsonb; exp boolean; fn text; tb text; refused boolean; ans jsonb; issues11 jsonb;
  today date := public.overseer__today(); rids uuid[]; n_before int; n_tasks int; n_all int; names text; mr record;
  tables text[] := array['mar_check_item', 'mar_check', 'mar_check_resident', 'mar_check_issue', 'mar_check_notice'];
  pubfn text[] := array['public.mar_check_items_list()', 'public.mar_check_start(uuid,date,uuid)', 'public.mar_check_save(uuid,jsonb)',
                        'public.mar_check_submit(uuid)', 'public.mar_check_home_residents(uuid)', 'public.mar_check_get(uuid)'];
  helpers int; bad int;
begin
  select * into p from proof_t.pick;

  -- (a) catalogue
  foreach tb in array tables loop
    perform proof_t.ok('a: ' || tb || ' row security on, no policy, no grant to anon / authenticated / PUBLIC',
      (select relrowsecurity from pg_class where oid = ('public.' || tb)::regclass)
      and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = tb)
      and not has_table_privilege('anon', 'public.' || tb, 'select,insert,update,delete,truncate,references,trigger')
      and not has_table_privilege('authenticated', 'public.' || tb, 'select,insert,update,delete,truncate,references,trigger')
      and not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = ('public.' || tb)::regclass and a.grantee = 0));
  end loop;
  foreach fn in array pubfn loop
    perform proof_t.ok('a: anon cannot, signed-in can execute ' || fn, not has_function_privilege('anon', fn, 'execute') and has_function_privilege('authenticated', fn, 'execute'));
    perform proof_t.ok('a: PUBLIC cannot execute ' || fn, not exists (select 1 from pg_proc q, aclexplode(coalesce(q.proacl, acldefault('f', q.proowner))) a where q.oid = fn::regprocedure and a.grantee = 0));
  end loop;
  select count(*) into helpers from pg_proc q where q.pronamespace = 'public'::regnamespace and (q.proname like 'overseer\_\_mc\_%' or q.proname = 'overseer__mar_check_gate');
  select count(*) into bad from pg_proc q where q.pronamespace = 'public'::regnamespace and (q.proname like 'overseer\_\_mc\_%' or q.proname = 'overseer__mar_check_gate')
     and (has_function_privilege('anon', q.oid, 'execute') or has_function_privilege('authenticated', q.oid, 'execute')
          or exists (select 1 from aclexplode(coalesce(q.proacl, acldefault('f', q.proowner))) a where a.grantee = 0));
  perform proof_t.ok('a: all 14 internal helpers exist and none is callable by anon, signed-in logins or PUBLIC', helpers = 14 and bad = 0, helpers || ' helpers, ' || bad || ' open');
  perform proof_t.ok('a: the task guard trigger is on task', exists (select 1 from pg_trigger where tgname = 'trg_task_mar_check_item_guard' and tgrelid = 'public.task'::regclass and not tgisinternal));

  -- (c) the 11 checks
  perform proof_t.ok('c: 11 checks MAR1 to MAR11, exactly one typed as days (MAR5)',
    (select count(*) from public.mar_check_item where active) = 11 and (select count(*) from public.mar_check_item where answer_kind = 'days' and code = 'MAR5') = 1
    and (select count(*) from public.mar_check_item where answer_kind = 'days') = 1);

  -- (b) every seat, before the overseer starts anything
  for s in select * from proof_t.seat order by role loop
    refused := true;
    foreach tb in array tables loop
      v := proof_t.try(s.uid, 'select count(*)::text from public.' || tb);
      if v <> 'err:42501' then refused := false; end if;
    end loop;
    perform proof_t.ok('b: all five tables refused 42501: ' || s.role, refused);

    exp := s.role in ('home_overseer', 'overseer_other', 'compliance_manager', 'home_director', 'executive_director', 'app_manager') or s.is_admin;
    v := proof_t.try(s.uid, 'select (public.mar_check_items_list() ->> ''ok'')');
    perform proof_t.ok('mar_check_items_list ' || case when exp then 'allowed' else 'refused 42501' end || ': ' || s.role, case when exp then v = 'ok:true' else v = 'err:42501' end, v);

    exp := s.role = 'home_overseer';
    v := proof_t.try(s.uid, format('select (public.mar_check_home_residents(%L) ->> ''ok'')', p.home));
    perform proof_t.ok('mar_check_home_residents (her own home) ' || case when exp then 'allowed' else 'refused 42501' end || ': ' || s.role, case when exp then v = 'ok:true' else v = 'err:42501' end, v);
    if not exp then
      v := proof_t.try(s.uid, format('select (public.mar_check_start(%L, %L, %L) ->> ''ok'')', p.home, p.w, gen_random_uuid()));
      perform proof_t.ok('mar_check_start refused 42501: ' || s.role, v = 'err:42501', v);
    end if;
  end loop;
  foreach fn in array array['select (public.mar_check_items_list() ->> ''ok'')', 'select (public.mar_check_get(gen_random_uuid()) ->> ''ok'')',
                            'select (public.mar_check_start(null, date ''2026-01-05'', gen_random_uuid()) ->> ''ok'')',
                            'select (public.mar_check_submit(gen_random_uuid()) ->> ''ok'')', 'select count(*)::text from public.mar_check'] loop
    v := proof_t.try(null, fn, 'anon');
    perform proof_t.ok('anon refused 42501: ' || left(fn, 50), v = 'err:42501', v);
  end loop;
  perform proof_t.ok('b: nothing was written by any refused start', (select count(*) from public.mar_check) = 0, (select count(*)::text from public.mar_check));

  select o into p.o from proof_t.pick;
  -- the overseer starts: window, idempotence, roster
  v := proof_t.try(p.o, format('select (public.mar_check_start(%L, %L, %L) ->> ''code'')', p.home, p.w - 7, gen_random_uuid()));
  perform proof_t.ok('window: a week before the first MAR week is refused (window_closed)', v = 'ok:window_closed', v);
  v := proof_t.try(p.o, format('select (public.mar_check_start(%L, %L, %L) ->> ''code'')', p.home, p.w + 1, gen_random_uuid()));
  perform proof_t.ok('window: a week that is not a Monday is refused (wrong_week)', v = 'ok:wrong_week', v);
  v := proof_t.try(p.o, format('select (public.mar_check_start(%L, %L, %L) ->> ''ok'')', p.home, p.w, '11111111-1111-4111-8111-111111111111'::uuid));
  perform proof_t.ok('c: the overseer starts her own home this week', v = 'ok:true', v);
  v := proof_t.try(p.o, format('select (public.mar_check_start(%L, %L, %L) ->> ''ok'')', p.home, p.w, '22222222-2222-4222-8222-222222222222'::uuid));
  select id into p.cid from public.mar_check where overseer_id = p.o and facility_id = p.home and week_start = p.w;
  perform proof_t.ok('c: a second start for the same home and week reuses the same check (one row)', v = 'ok:true' and (select count(*) from public.mar_check where overseer_id = p.o and facility_id = p.home and week_start = p.w) = 1, v);
  update proof_t.pick set cid = p.cid;
  select count(*) into p.n_roster from public.mar_check_resident where mar_check_id = p.cid and left_at is null;
  perform proof_t.ok('c: the roster snapshot is exactly the CRM residents of the home',
    p.n_roster = (select count(*) from public.overseer__mc_home_roster(p.home))
    and not exists (select 1 from public.mar_check_resident m where m.mar_check_id = p.cid and m.left_at is null and not exists (select 1 from public.overseer__mc_home_roster(p.home) h where h.id = m.resident_id)),
    p.n_roster::text);

  -- an incomplete submit creates nothing
  n_before := (select count(*) from public.task where task_type = 'mar_check_item');
  v := proof_t.try(p.o, format('select (public.mar_check_submit(%L) ->> ''code'')', p.cid));
  perform proof_t.ok('e: submit with unanswered residents is refused (answer_missing) and creates no task', v = 'ok:answer_missing' and (select count(*) from public.task where task_type = 'mar_check_item') = n_before, v);

  -- other seats cannot write or submit her check; leadership cannot write
  for s in select * from proof_t.seat where role <> 'home_overseer' order by role loop
    v := proof_t.try(s.uid, format('select (public.mar_check_save(%L, ''[]''::jsonb) ->> ''ok'')', p.cid));
    perform proof_t.ok('mar_check_save refused 42501: ' || s.role, v = 'err:42501', v);
    v := proof_t.try(s.uid, format('select (public.mar_check_submit(%L) ->> ''ok'')', p.cid));
    perform proof_t.ok('mar_check_submit refused 42501: ' || s.role, v = 'err:42501', v);
    exp := s.role in ('compliance_manager', 'home_director', 'executive_director', 'app_manager') or s.is_admin;
    v := proof_t.try(s.uid, format('select (public.mar_check_get(%L) ->> ''ok'')', p.cid));
    perform proof_t.ok('mar_check_get (read only) ' || case when exp then 'allowed for leadership' else 'refused 42501' end || ': ' || s.role, case when exp then v = 'ok:true' else v = 'err:42501' end, v);
  end loop;
  perform proof_t.ok('e: every refusal above left the check a draft with no task', (select status from public.mar_check where id = p.cid) = 'draft'
    and (select count(*) from public.task where task_type = 'mar_check_item') = n_before);

  -- (c)(d) answers: resident 1 carries all 11 checks, resident 2 carries two (one urgent supply), resident 3 has a 15 to 21 day notice with Order it now
  select array_agg(x.id order by x.name, x.id) into rids from (select h.id, h.name from public.overseer__mc_home_roster(p.home) h where not public.overseer__mc_on_hold(h.id) order by h.name, h.id limit 3) x;
  update proof_t.pick set r1 = rids[1], r2 = rids[2], r3 = rids[3];
  issues11 := (select jsonb_agg(case when i.code = 'MAR5' then jsonb_build_object('item_code', 'MAR5', 'medication_name', 'Proof Med A', 'days', 10)
                                    else jsonb_build_object('item_code', i.code) end order by i.sort) from public.mar_check_item i where i.active);
  ans := (select jsonb_agg(case h.id
      when rids[1] then jsonb_build_object('resident_id', h.id, 'status', 'not_met', 'issues', issues11)
      when rids[2] then jsonb_build_object('resident_id', h.id, 'status', 'needs_attention', 'issues',
                          jsonb_build_array(jsonb_build_object('item_code', 'MAR3'), jsonb_build_object('item_code', 'MAR5', 'medication_name', 'Proof Med C', 'days', 5)))
      when rids[3] then jsonb_build_object('resident_id', h.id, 'status', 'met', 'notices',
                          jsonb_build_array(jsonb_build_object('medication_name', 'Proof Med B', 'days', 18, 'order_now', true)))
      else jsonb_build_object('resident_id', h.id, 'status', 'met') end)
    from public.overseer__mc_home_roster(p.home) h);
  perform proof_t.ok('c: one resident can carry all 11 checks as problems', jsonb_array_length(issues11) = 11 and (select count(distinct e ->> 'item_code') from jsonb_array_elements(issues11) e) = 11);
  v := proof_t.try(p.o, format('select (public.mar_check_save(%L, %L::jsonb) ->> ''ok'')', p.cid, ans::text));
  perform proof_t.ok('c: the overseer saves every answer', v = 'ok:true', v);
  perform proof_t.ok('c: 13 problems saved (11 + 2), 1 urgent, 1 notice that is not a problem',
    (select count(*) from public.mar_check_issue where mar_check_id = p.cid) = 13 and (select count(*) from public.mar_check_issue where mar_check_id = p.cid and urgent) = 1
    and (select count(*) from public.mar_check_notice where mar_check_id = p.cid) = 1);
  perform proof_t.ok('c: the resident with an urgent supply is stored as No (worst result)', (select status from public.mar_check_resident where mar_check_id = p.cid and resident_id = rids[2]) = 'not_met');

  -- (d) submit
  v := proof_t.try(p.o, format('select public.mar_check_submit(%L)::text', p.cid));
  j := case when v like 'ok:%' then substr(v, 4)::jsonb else '{}'::jsonb end;
  perform proof_t.ok('d: submit succeeds', j ->> 'ok' = 'true', v);
  perform proof_t.ok('d: tasks_created = 13, urgent_alerts = 1, urgent_issues = 1, order_tasks_created = 1',
    (j ->> 'tasks_created') = '13' and (j ->> 'urgent_alerts') = '1' and (j ->> 'urgent_issues') = '1' and (j ->> 'order_tasks_created') = '1', left(v, 300));
  perform proof_t.ok('d: the 13 problem tasks: type mar_check_item, source auto, pending, assigned to the overseer, her home',
    (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = p.cid
       and t.task_type = 'mar_check_item' and t.source = 'auto' and t.status = 'pending' and t.assigned_to = p.o and t.facility_id = p.home) = 13);
  perform proof_t.ok('d: SAME DAY: every problem task is due today (Pacific ' || today || '), the day the check was submitted',
    (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = p.cid and t.due_date = today) = 13
    and (select (submitted_at at time zone 'America/Los_Angeles')::date from public.mar_check where id = p.cid) = today);
  perform proof_t.ok('d: exactly one problem task is high priority (the urgent supply), the rest normal',
    (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = p.cid and t.priority = 'high') = 1
    and (select count(*) from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = p.cid and t.priority = 'normal') = 12);
  perform proof_t.ok('d: resident 1 has 11 problems and 11 tasks, one for each of the 11 different checks',
    (select count(*) from public.mar_check_issue where mar_check_id = p.cid and resident_id = rids[1] and task_id is not null) = 11
    and (select count(distinct item_code) from public.mar_check_issue where mar_check_id = p.cid and resident_id = rids[1]) = 11);
  perform proof_t.ok('d: the Order it now task exists, one, assigned to the overseer, linked to the notice',
    (select count(*) from public.mar_check_notice n join public.task t on t.id = n.task_id where n.mar_check_id = p.cid and t.assigned_to = p.o and t.task_type = 'mar_check_item') = 1);
  perform proof_t.ok('d: INFO Order it now is due ' || (select t.due_date::text from public.mar_check_notice n join public.task t on t.id = n.task_id where n.mar_check_id = p.cid)
    || ' = the later of this week''s Thursday ' || public.overseer__thursday(p.w) || ' and today ' || today,
    (select t.due_date from public.mar_check_notice n join public.task t on t.id = n.task_id where n.mar_check_id = p.cid) = public.overseer__mc_order_due(p.w, today));
  perform proof_t.ok('d: EXCEPTION KEPT: a check done on the Tuesday after the window opens makes Order it now due the Thursday (' || public.overseer__thursday(p.w) || '), not the same day',
    public.overseer__mc_order_due(p.w, p.w + 1) = public.overseer__thursday(p.w) and public.overseer__thursday(p.w) > p.w + 1);
  perform proof_t.ok('d: the check row''s own due_date column is the Thursday (' || (select due_date::text from public.mar_check where id = p.cid) || '), set when the check starts; the tasks do not use it',
    (select due_date from public.mar_check where id = p.cid) = public.overseer__thursday(p.w));
  perform proof_t.ok('d: no task from this check is assigned to anyone but the overseer',
    not exists (select 1 from public.task t where t.id in (select task_id from public.mar_check_issue where mar_check_id = p.cid and task_id is not null union select task_id from public.mar_check_notice where mar_check_id = p.cid and task_id is not null) and t.assigned_to is distinct from p.o));
  perform proof_t.ok('d: one created event per task (14)', (select count(*) from public.task_event e where e.event = 'created'
    and e.task_id in (select task_id from public.mar_check_issue where mar_check_id = p.cid and task_id is not null union select task_id from public.mar_check_notice where mar_check_id = p.cid and task_id is not null)) = 14);
  select string_agg(m.resident_name, '|') into names from public.mar_check_resident m where m.mar_check_id = p.cid and m.resident_id in (rids[1], rids[2], rids[3]);
  perform proof_t.ok('d: ONE critical alert for the check, for the home director and team leads',
    (select count(*) from public.system_alert a where a.alert_type = 'mar_check_urgent' and a.source_entity_id = p.cid::text and a.severity = 'critical') = 1
    and (select a.assigned_role from public.system_alert a where a.alert_type = 'mar_check_urgent' and a.source_entity_id = p.cid::text) = 'home_director'
    and (select a.notify_roles from public.system_alert a where a.alert_type = 'mar_check_urgent' and a.source_entity_id = p.cid::text) @> array['home_director', 'compliance_manager']);
  perform proof_t.ok('d: the alert text holds no resident name and no medication',
    not exists (select 1 from public.system_alert a, public.mar_check_resident m where a.alert_type = 'mar_check_urgent' and a.source_entity_id = p.cid::text and m.mar_check_id = p.cid
                and (position(lower(m.resident_name) in lower(a.title || ' ' || a.description)) > 0))
    and not exists (select 1 from public.system_alert a where a.alert_type = 'mar_check_urgent' and a.source_entity_id = p.cid::text and (a.title || a.description) ilike '%Proof Med%'));
  perform proof_t.ok('d: no task title names a resident or medication (task-reminder-sweep mails the title)',
    not exists (select 1 from public.task t join public.mar_check_issue i on i.task_id = t.id join public.mar_check_resident m on m.mar_check_id = i.mar_check_id and m.resident_id = i.resident_id
                 where i.mar_check_id = p.cid and (position(lower(m.resident_name) in lower(t.title)) > 0 or t.title ilike '%Proof Med%')));

  -- (e) a second submit creates nothing
  n_all := (select count(*) from public.task where task_type = 'mar_check_item');
  v := proof_t.try(p.o, format('select public.mar_check_submit(%L)::text', p.cid));
  j := case when v like 'ok:%' then substr(v, 4)::jsonb else '{}'::jsonb end;
  perform proof_t.ok('e: a second submit says already_submitted and creates nothing', j ->> 'already_submitted' = 'true' and (j ->> 'tasks_created') = '0'
    and (select count(*) from public.task where task_type = 'mar_check_item') = n_all, left(v, 200));
  v := proof_t.try(p.o, format('select (public.mar_check_save(%L, ''[]''::jsonb) ->> ''code'')', p.cid));
  perform proof_t.ok('e: a submitted check cannot be saved again (already_submitted)', v = 'ok:already_submitted', v);

  -- the task guard: the assignee cannot move the due date, delete the task, or create a MAR task from the browser
  select t.id into p.cid from public.task t join public.mar_check_issue i on i.task_id = t.id where i.mar_check_id = (select cid from proof_t.pick) order by i.seq limit 1;
  v := proof_t.try(p.o, format('update public.task set due_date = due_date + 1 where id = %L returning id::text', p.cid));
  perform proof_t.ok('e: the overseer cannot change the due date of a MAR task (42501)', v = 'err:42501', v);
  v := proof_t.try(p.o, format('delete from public.task where id = %L returning id::text', p.cid));
  perform proof_t.ok('e: the overseer cannot delete a MAR task (42501)', v = 'err:42501', v);
  v := proof_t.try(p.o, 'insert into public.task (task_type, title, assigned_to, status) values (''mar_check_item'', ''x'', auth.uid(), ''pending'') returning id::text');
  perform proof_t.ok('e: the overseer cannot create a MAR task by hand (42501)', v = 'err:42501', v);
  select cid into p.cid from proof_t.pick;

  -- (f) leadership reads the submitted check, the other overseer does not
  v := proof_t.try((select uid from proof_t.seat where role = 'overseer_other'), format('select (public.mar_check_get(%L) ->> ''ok'')', p.cid));
  perform proof_t.ok('f: an overseer who does not hold the home is refused on her check (42501)', v = 'err:42501' or (select count(*) from proof_t.seat where role = 'overseer_other') = 0, v);
  v := proof_t.try((select uid from proof_t.seat where role = 'overseer_other'), format('select (public.mar_check_start(%L, %L, %L) ->> ''ok'')', p.home, p.w, gen_random_uuid()));
  perform proof_t.ok('f: the same overseer cannot start that home (42501)', v = 'err:42501' or (select count(*) from proof_t.seat where role = 'overseer_other') = 0, v);

  -- Practice creates no task
  n_all := (select count(*) from public.task where task_type = 'mar_check_item');
  v := proof_t.try(p.o, format('select (public.mar_check_start(null, %L, %L) ->> ''ok'')', p.w - 14, gen_random_uuid()));
  perform proof_t.ok('e: Practice can be started for a past week (exempt from the window)', v = 'ok:true', v);
  select m.id into p.cid from public.mar_check m where m.overseer_id = p.o and m.is_practice;
  v := proof_t.try(p.o, format('select (public.mar_check_save(%L, %L::jsonb) ->> ''ok'')', p.cid,
    (select jsonb_agg(jsonb_build_object('resident_id', q.id, 'status', 'needs_attention', 'issues', jsonb_build_array(jsonb_build_object('item_code', 'MAR3')))) from public.overseer__mc_practice_residents() q)::text));
  perform proof_t.ok('e: Practice answers save', v = 'ok:true', v);
  v := proof_t.try(p.o, format('select public.mar_check_submit(%L)::text', p.cid));
  j := case when v like 'ok:%' then substr(v, 4)::jsonb else '{}'::jsonb end;
  perform proof_t.ok('e: a Practice submit creates no task and no alert', j ->> 'ok' = 'true' and (j ->> 'tasks_created') = '0'
    and (select count(*) from public.task where task_type = 'mar_check_item') = n_all
    and (select count(*) from public.system_alert where alert_type = 'mar_check_urgent') = 1, left(v, 200));

  -- no page switch moved, and the 14 helpers were not touched
  perform proof_t.ok('g: all 7 page_open.* switches are still "false"', (select count(*) from public.overseer_rule where key like 'page_open.%' and value = '"false"'::jsonb) = 7);

  raise exception E'MAR CHECK (S7) LIVE DRY RUN - rolled back\nPASS %  FAIL %\nhome roster used: % residents not on hold + holds; test week %; today (Pacific) %\n%',
    (select count(*) from proof_t.r where status = 'PASS'), (select count(*) from proof_t.r where status = 'FAIL'), p.n_roster, p.w, today,
    (select string_agg(status || ' ' || label || coalesce('  [' || detail || ']', ''), E'\n' order by (status = 'PASS'), n) from proof_t.r);
end $proof$;
