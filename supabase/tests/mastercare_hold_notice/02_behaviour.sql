-- Behaviour proofs for 20261021024056_mastercare_hold_notice_tasks.
-- Runs on the local fixture AND, inside a transaction that is always rolled
-- back (it ends by raising), against production data. Results are collected
-- in zz_r and returned in the final error message. Nothing is committed.
-- Blocks between LOCAL-ONLY markers are left out of the production run.
create temp table if not exists zz_r (step serial, label text, data jsonb);

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', case when p is null then '' else json_build_object('sub', p, 'role', 'authenticated')::text end, true);
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), true);
$$;

create or replace function pg_temp.try(p_label text, p_sql text) returns void language plpgsql as $$
declare v text;
begin
  begin
    if p_sql ~* '^\s*select' then execute p_sql into v; else execute p_sql; end if;
    insert into zz_r (label, data) values (p_label, jsonb_build_object('result', 'ALLOWED', 'value', v));
  exception when others then
    insert into zz_r (label, data) values (p_label, jsonb_build_object('result', 'REFUSED', 'sqlstate', sqlstate, 'message', sqlerrm));
  end;
end $$;

-- The resident of the newest active Long-Term hold (a real resident on
-- production) is used for the simulated new holds.
create temp table zz_ctx as
select (select e.resident_id from public.resident_hold_event e
         where e.status = 'active' and e.payer_alias_id = '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'
         order by e.hold_start desc limit 1) as resident_id,
       '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'::uuid as lt_alias,
       '4ed10c09-bb96-4097-a3a7-c1602e15a875'::uuid as recup_alias,
       public.hold_notice_go_live() as go,
       'Resident Services <residentservices@inbox.sacseniorcarecrm.com>'::text as sender;

-- Simulated NEW holds, all starting 1 minute after go-live.
--   A skip · B mark by hand · C returned before any send · D bypass attempt
--   E send + return · F Recuperative · G AWOL reason · I recipient / release /
--   stuck claim · J returned after a claim, before it was confirmed
create temp table zz_h (tag text primary key, id uuid);
insert into zz_h
select tag, gen_random_uuid() from unnest(array['A','B','C','D','E','F','G','I','J','L','M','N','O']) tag;

insert into public.resident_hold_event (id, resident_id, hold_start, hold_reason, status, payer_alias_id, payer_alias_canonical)
select h.id, c.resident_id, c.go + interval '1 minute',
       case h.tag when 'G' then 'awol_elopement' else 'emergency_room' end,
       'active',
       case h.tag when 'F' then c.recup_alias else c.lt_alias end,
       case h.tag when 'F' then 'mastercare_recuperative' else 'mastercare_long_term' end
  from zz_h h cross join zz_ctx c;

-- ── generator ──
insert into zz_r (label, data)
select 'B1 dry run at start+47h (expect: nothing)', coalesce(jsonb_agg(to_jsonb(g)), '[]')
  from zz_ctx c, public.generate_hold_notice_tasks(true, c.go + interval '1 minute' + interval '47 hours') g;

insert into zz_r (label, data)
select 'B2 dry run at start+49h', coalesce(jsonb_agg(jsonb_build_object(
         'hold', (select tag from zz_h where id = g.hold_id), 'action', g.action, 'assignee', g.assignee_email,
         'reviewer', g.reviewer_email, 'due', g.due_date, 'title', g.title) order by g.hold_id, g.assignee_email), '[]')
  from zz_ctx c, public.generate_hold_notice_tasks(true, c.go + interval '49 hours') g;

insert into zz_r (label, data)
select 'B3 dry run created nothing', jsonb_build_object('tasks', (select count(*) from public.task where task_type = 'mastercare_hold_notice'));

insert into zz_r (label, data)
select 'B4 real run at start+49h (counts by action)', jsonb_object_agg(action, n) from
 (select g.action, count(*) n from zz_ctx c, public.generate_hold_notice_tasks(false, c.go + interval '49 hours') g group by 1) x;

insert into zz_r (label, data)
select 'B5 one created copy', to_jsonb(t)
  from (select t.task_type, t.title, t.description, t.acceptance_criteria, t.priority, t.due_date, t.status, t.source,
               t.source_entity_type,
               (select email from public.user_profile where id = t.assigned_to) assignee,
               (select email from public.user_profile where id = t.reviewer_id) reviewer,
               (select email from public.user_profile where id = t.assigned_by) assigner,
               (select count(*) from public.system_alert a where a.task_id = t.id) alerts
          from public.task t
         where t.task_type = 'mastercare_hold_notice' and t.source_entity_id = (select id from zz_h where tag = 'A')
         order by t.assigned_to limit 1) t;

insert into zz_r (label, data)
select 'B6 reviewer per assignee (hold A)', jsonb_agg(jsonb_build_object(
  'assignee', (select email from public.user_profile where id = t.assigned_to),
  'reviewer', (select email from public.user_profile where id = t.reviewer_id),
  'priority', t.priority, 'due', t.due_date, 'status', t.status) order by t.assigned_to)
  from public.task t where t.task_type = 'mastercare_hold_notice' and t.source_entity_id = (select id from zz_h where tag = 'A');

insert into zz_r (label, data)
select 'B7 totals after real run', jsonb_build_object(
  'tasks', (select count(*) from public.task where task_type = 'mastercare_hold_notice'),
  'alerts', (select count(*) from public.system_alert where alert_type = 'mastercare_hold_notice_due'),
  'tasks_for_F_recuperative', (select count(*) from public.task where source_entity_id = (select id from zz_h where tag = 'F')),
  'tasks_for_G_awol', (select count(*) from public.task where source_entity_id = (select id from zz_h where tag = 'G')));

insert into zz_r (label, data)
select 'B8 re-run (expect: all skipped)', jsonb_object_agg(action, n) from
 (select g.action, count(*) n from zz_ctx c, public.generate_hold_notice_tasks(false, c.go + interval '50 hours') g group by 1) x;

create temp table zz_t as
select t.id, (select tag from zz_h where id = t.source_entity_id) tag, t.assigned_to
  from public.task t where t.task_type = 'mastercare_hold_notice';

-- ── review finding 1: resolving a notice alert must not break resolve_alert_tasks() ──
insert into public.task (id, task_type, title, acceptance_criteria, status, due_date)
values ('eeeeeeee-0000-4000-8000-0000000000aa', 'general', 'zz other task', 'zz', 'pending', (now() at time zone 'America/Los_Angeles')::date);
insert into public.system_alert (alert_type, title, task_id, resolved_at, context_key)
values ('zz_other', 'zz', 'eeeeeeee-0000-4000-8000-0000000000aa', now(), 'zz_other_ctx');
update public.system_alert set resolved_at = now(), resolved_by = 'zz test'
 where task_id = (select id from zz_t where tag = 'B' order by id limit 1);
insert into zz_r (label, data)
select 'R0 resolve_alert_tasks() after a notice alert was resolved', jsonb_build_object('returned', public.resolve_alert_tasks());
insert into zz_r (label, data)
select 'R1 tasks after resolve_alert_tasks()', jsonb_build_object(
  'other_task', (select status from public.task where id = 'eeeeeeee-0000-4000-8000-0000000000aa'),
  'hold_B_copies', (select jsonb_agg(status order by id) from public.task where source_entity_id = (select id from zz_h where tag = 'B')));

-- ── guard: no direct closing / editing / deleting / inserting ──
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');  -- Esther
select pg_temp.try('C1 Mark done (submitted) on own copy',
  format('update public.task set status = %L where id = %L', 'submitted', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C2 approve while hold not notified',
  format('update public.task set status = %L where id = %L', 'approved', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C3 cancel directly',
  format('update public.task set status = %L where id = %L', 'cancelled', (select id from zz_t where tag='A' order by id limit 1)));
-- LOCAL-ONLY-START
select pg_temp.try('C4 delete a copy',
  format('delete from public.task where id = %L', (select id from zz_t where tag='A' order by id limit 1)));
-- LOCAL-ONLY-END
select pg_temp.try('C5 reassign a copy',
  format('update public.task set assigned_to = %L where id = %L', '56e8c703-491b-4d22-98b5-cb982d92dd1a', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C6 insert a notice task directly',
  format('insert into public.task (task_type, title, acceptance_criteria, due_date, status, assigned_to, source_entity_id) values (%L, %L, %L, %L, %L, %L, %L)',
    'mastercare_hold_notice', 'x', 'x', '2026-10-30', 'pending', '56e8c703-491b-4d22-98b5-cb982d92dd1a', (select id from zz_h where tag='A')));
select pg_temp.try('C7 change task type away',
  format('update public.task set task_type = %L where id = %L', 'general', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C9 push the due date out',
  format('update public.task set due_date = due_date + 30 where id = %L', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C10 point the reviewer elsewhere',
  format('update public.task set reviewer_id = %L where id = %L', '56e8c703-491b-4d22-98b5-cb982d92dd1a', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C11 snooze / touch activity (allowed fields)',
  format('update public.task set last_activity_at = now(), reminder_stage = %L where id = %L', 'due_soon', (select id from zz_t where tag='A' order by id limit 1)));

-- review finding 2: a home director stamps the hold by hand, then approves a copy
select pg_temp.as_user('56e8c703-491b-4d22-98b5-cb982d92dd1a');  -- Una (home_director)
update public.resident_hold_event set notification_sent = true, notification_sent_at = now()
 where id = (select id from zz_h where tag = 'D');
select pg_temp.try('C8 approve a copy after stamping the hold directly (no Send / Mark)',
  format('update public.task set status = %L, review_note = %L where id = %L', 'approved', 'done', (select id from zz_t where tag='D' order by id limit 1)));
update public.resident_hold_event set notification_sent = false, notification_sent_at = null
 where id = (select id from zz_h where tag = 'D');

-- ── Skip ──
select pg_temp.try('D1 Skip by a non-assignee', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), 'no'));
select pg_temp.try('D2 Mark notified by a non-assignee', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='B')));
select pg_temp.as_user(null);
select pg_temp.try('D3 Skip with no login', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), 'no'));
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');  -- Esther
select pg_temp.try('D4 Skip with blank reason', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), '   '));
insert into zz_r (label, data)
select 'D5 Skip by Esther with a reason (copies closed)',
       jsonb_build_object('closed', public.hold_notice_skip((select id from zz_t where tag='A' order by id limit 1), 'Resident back already; MasterCare called.'));
insert into zz_r (label, data)
select 'D6 hold A copies after Skip', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'events', (select jsonb_agg(jsonb_build_object('event', e.event, 'actor', (select email from public.user_profile where id = e.actor_id), 'detail', e.detail)) from public.task_event e where e.task_id = t.id),
         'open_alerts', (select count(*) from public.system_alert a where a.task_id = t.id and a.resolved_at is null)) order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='A');
insert into zz_r (label, data)
select 'D7 hold A itself after Skip', jsonb_build_object('notification_sent', notification_sent, 'sent_at', notification_sent_at, 'method', notification_method, 'status', status)
  from public.resident_hold_event where id = (select id from zz_h where tag='A');
select pg_temp.try('D8 Skip again', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), 'again'));
select pg_temp.try('D9 reopen a skipped copy', format('update public.task set status = %L where id = %L', 'pending', (select id from zz_t where tag='A' order by id limit 1)));
insert into zz_r (label, data)
select 'D10 leave check on skipped hold A', to_jsonb(public.hold_notice_check((select id from zz_h where tag='A'), 'leave', (select go from zz_ctx) + interval '49 hours'));

-- ── Mark MasterCare notified by hand (Nina) ──
select pg_temp.as_user('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');
insert into zz_r (label, data)
select 'E1 Mark notified by hand by Nina (copies closed)', jsonb_build_object('closed', public.hold_notice_mark_by_hand((select id from zz_h where tag='B')));
insert into zz_r (label, data)
select 'E2 hold B after', jsonb_build_object('notification_sent', notification_sent, 'sent_at_set', notification_sent_at is not null, 'method', notification_method, 'status', status, 'hold_end', hold_end)
  from public.resident_hold_event where id = (select id from zz_h where tag='B');
insert into zz_r (label, data)
select 'E3 hold B copies after', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'actors', (select jsonb_agg((select email from public.user_profile where id = e.actor_id)) from public.task_event e where e.task_id = t.id)) order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='B');
select pg_temp.try('E4 Mark notified again', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='B')));
select pg_temp.try('E5 Mark notified on an old (pre-go-live) hold',
  format('select public.hold_notice_mark_by_hand(%L)', (select id from public.resident_hold_event where status='active' and hold_start < (select go from zz_ctx) order by hold_start desc limit 1)));
select pg_temp.try('E6 Mark notified on the Recuperative hold', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='F')));

-- ── hold C returns (the columns handleReturn writes) before anyone sends ──
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');
update public.resident_hold_event
   set status = 'returned', hold_end = (select go from zz_ctx) + interval '60 hours', return_notification_sent = false
 where id = (select id from zz_h where tag='C');
insert into zz_r (label, data)
select 'F1 hold C after Mark Returned (columns exactly as written)', jsonb_build_object('status', status, 'hold_end', hold_end, 'notification_sent', notification_sent, 'return_notification_sent', return_notification_sent)
  from public.resident_hold_event where id = (select id from zz_h where tag='C');
insert into zz_r (label, data)
select 'F2 hold C copies after return', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'events', (select count(*) from public.task_event e where e.task_id = t.id)) order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='C');
insert into zz_r (label, data)
select 'F3 return check on hold C', to_jsonb(public.hold_notice_check((select id from zz_h where tag='C'), 'return'));

-- Claims use the real clock (now()), so for the send part move go-live and
-- the simulated holds back 49 hours (inside this test transaction only).
-- Real holds that start inside that window are reported (S0); the steps
-- below act only on the simulated holds, and everything is rolled back.
update public.app_config set value = to_char((now() - interval '49 hours 1 minute') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
 where key = 'hold_notice_go_live_at';
update public.resident_hold_event set hold_start = now() - interval '49 hours' where id in (select id from zz_h);
insert into zz_r (label, data)
select 'S0 real holds inside the shifted window (test only, informational)', to_jsonb((select count(*) from public.resident_hold_event e
  where e.id not in (select id from zz_h) and e.hold_start >= public.hold_notice_go_live()));

-- ── Send flow on hold E (service role: no login) ──
select pg_temp.as_user(null);
insert into zz_r (label, data)
select 'D11 claim on skipped hold A', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='A'), 'leave'));
insert into zz_r (label, data)
select 'S1 first claim on E', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='E'), 'leave'));
insert into zz_r (label, data)
select 'S2 second claim on E (a second click)', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='E'), 'leave'));
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');
select pg_temp.try('S3 Skip while the send is in progress', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='E' limit 1), 'changed my mind'));
select pg_temp.as_user('56e8c703-491b-4d22-98b5-cb982d92dd1a');
update public.resident_hold_event set notification_sent_at = now() where id = (select id from zz_h where tag='E');
select pg_temp.try('S4 direct approve after the claim (stamped by hand)',
  format('update public.task set status = %L where id = %L', 'approved', (select id from zz_t where tag='E' order by id limit 1)));
update public.resident_hold_event set notification_sent_at = null where id = (select id from zz_h where tag='E');
select pg_temp.as_user(null);
select pg_temp.try('S5 record the send (actor Esther)', format('select public.hold_notice_record_sent(%L, %L, %L, %L, %L)',
  (select id from zz_h where tag='E'), 'leave', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'coc@mastercareplan.com', (select sender from zz_ctx)));
insert into zz_r (label, data)
select 'S6 hold E copies after send', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'actors', (select jsonb_agg((select email from public.user_profile where id = e.actor_id)) from public.task_event e where e.task_id = t.id),
         'open_alerts', (select count(*) from public.system_alert a where a.task_id = t.id and a.resolved_at is null)) order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='E');
insert into zz_r (label, data)
select 'S7 hold E after send', jsonb_build_object('notification_sent', notification_sent, 'sent_at_set', notification_sent_at is not null, 'method', notification_method)
  from public.resident_hold_event where id = (select id from zz_h where tag='E');
select pg_temp.try('S8 record the same send again', format('select public.hold_notice_record_sent(%L, %L, %L, %L, %L)',
  (select id from zz_h where tag='E'), 'leave', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'coc@mastercareplan.com', 'x'));
update public.resident_hold_event set status = 'returned', hold_end = (select go from zz_ctx) + interval '70 hours', return_notification_sent = false
 where id = (select id from zz_h where tag='E');
insert into zz_r (label, data)
select 'S9 return check on E', to_jsonb(public.hold_notice_check((select id from zz_h where tag='E'), 'return'));
insert into zz_r (label, data)
select 'S10 return claim on E', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='E'), 'return'));
insert into zz_r (label, data)
select 'S11 return claim on E again', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='E'), 'return'));
select pg_temp.try('S12 record the return send', format('select public.hold_notice_record_sent(%L, %L, %L, %L, %L)',
  (select id from zz_h where tag='E'), 'return', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'coc@mastercareplan.com', (select sender from zz_ctx)));
update public.resident_hold_event set return_notification_sent = false where id = (select id from zz_h where tag='E');
insert into zz_r (label, data)
select 'S14 after a discharge upload resets the flag', jsonb_build_object(
  'check', public.hold_notice_check((select id from zz_h where tag='E'), 'return'),
  'claim', public.hold_notice_claim((select id from zz_h where tag='E'), 'return'));
update public.resident_hold_event set return_notification_sent = true where id = (select id from zz_h where tag='E');
select pg_temp.try('S12b record the return send again', format('select public.hold_notice_record_sent(%L, %L, %L, %L, %L)',
  (select id from zz_h where tag='E'), 'return', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', 'coc@mastercareplan.com', 'x'));
insert into zz_r (label, data)
select 'S13 hold E return fields', jsonb_build_object('return_notification_sent', return_notification_sent, 'return_sent_at_set', return_notification_sent_at is not null, 'status', status)
  from public.resident_hold_event where id = (select id from zz_h where tag='E');

-- ── hold J returned after the claim, before the send was confirmed ──
insert into zz_r (label, data)
select 'J0 claim on J', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='J'), 'leave'));
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');
update public.resident_hold_event set status = 'returned', hold_end = (select go from zz_ctx) + interval '55 hours'
 where id = (select id from zz_h where tag='J');
insert into zz_r (label, data)
select 'J1 hold J copies after return mid-send (expect still pending)', jsonb_agg(t.status order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='J');
select pg_temp.as_user(null);
select pg_temp.try('J2 record the send on J', format('select public.hold_notice_record_sent(%L, %L, %L, %L, %L)',
  (select id from zz_h where tag='J'), 'leave', '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', 'coc@mastercareplan.com', (select sender from zz_ctx)));
insert into zz_r (label, data)
select 'J3 hold J copies after record', jsonb_agg(t.status order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='J');

-- ── hold I: recipient rules, release, stuck claim ──
update public.payer_alias set hold_notification_email = 'billing@mastercareplan.com' where id = (select lt_alias from zz_ctx);
insert into zz_r (label, data) select 'I1 claim with billing@', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
update public.payer_alias set hold_notification_email = 'billing+x@mastercareplan.com' where id = (select lt_alias from zz_ctx);
insert into zz_r (label, data) select 'I1b claim with billing+x@', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
update public.payer_alias set hold_notification_email = 'someone@gmail.com' where id = (select lt_alias from zz_ctx);
insert into zz_r (label, data) select 'I2 claim with another domain', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
update public.payer_alias set hold_notification_email = '  ' where id = (select lt_alias from zz_ctx);
insert into zz_r (label, data) select 'I3 claim with a blank address', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
update public.payer_alias set hold_notification_email = 'coc@mastercareplan.com, x@gmail.com' where id = (select lt_alias from zz_ctx);
insert into zz_r (label, data) select 'I4 claim with two addresses', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
update public.payer_alias set hold_notification_email = 'coc@mastercareplan.com' where id = (select lt_alias from zz_ctx);
insert into zz_r (label, data) select 'I5 recipient after restore', to_jsonb(public.hold_notice_recipient((select id from zz_h where tag='I')));
insert into zz_r (label, data) select 'I6 claim on I', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
insert into zz_r (label, data) select 'I7 release on I (send failed)', to_jsonb(public.hold_notice_release((select id from zz_h where tag='I'), 'leave'));
insert into zz_r (label, data) select 'I8 hold I after release', to_jsonb((select notification_sent from public.resident_hold_event where id = (select id from zz_h where tag='I')));
insert into zz_r (label, data) select 'I9 claim on I again, then the send never confirms', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='I'), 'leave'));
select pg_temp.as_user('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');
select pg_temp.try('I9b Mark notified while the send is still in progress', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='I')));
update public.resident_hold_event set notification_claimed_at = now() - interval '20 minutes' where id = (select id from zz_h where tag='I');
insert into zz_r (label, data)
select 'I10 Mark notified by hand recovers the stuck claim', jsonb_build_object('closed', public.hold_notice_mark_by_hand((select id from zz_h where tag='I')));
insert into zz_r (label, data)
select 'I10b hold I after Mark', jsonb_build_object('method', notification_method, 'sent_at_set', notification_sent_at is not null)
  from public.resident_hold_event where id = (select id from zz_h where tag='I');
select pg_temp.as_user(null);
insert into zz_r (label, data)
select 'I11 Recuperative claims', jsonb_build_object(
  'leave', public.hold_notice_claim((select id from zz_h where tag='F'), 'leave'),
  'return', public.hold_notice_claim((select id from zz_h where tag='F'), 'return'));

-- ── dead claims, release after the hold ended, system actor, no-copy Mark ──
select pg_temp.as_user(null);
insert into zz_r (label, data) select 'L0 claim on L', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='L'), 'leave'));
insert into zz_r (label, data) select 'M0 claim on M', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='M'), 'leave'));
insert into zz_r (label, data) select 'N0 claim on N', to_jsonb(public.hold_notice_claim((select id from zz_h where tag='N'), 'leave'));
update public.resident_hold_event set status = 'returned', hold_end = now() where id in (select id from zz_h where tag in ('M','N'));
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');
select pg_temp.try('M1 Skip while the claim on returned M is fresh', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='M' limit 1), 'stuck'));
update public.resident_hold_event set notification_claimed_at = now() - interval '20 minutes' where id = (select id from zz_h where tag='M');
select pg_temp.try('M2 Skip takes over the dead claim on returned M', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='M' limit 1), 'send died'));
insert into zz_r (label, data)
select 'M2b Skip note after takeover', to_jsonb((select review_note from public.task where source_entity_id = (select id from zz_h where tag='M') order by id limit 1));
insert into zz_r (label, data)
select 'M3 hold M after', jsonb_build_object('copies', (select jsonb_agg(status order by id) from public.task where source_entity_id = (select id from zz_h where tag='M')),
  'notification_sent', (select notification_sent from public.resident_hold_event where id = (select id from zz_h where tag='M')));
select pg_temp.as_user(null);
insert into zz_r (label, data) select 'N1 release on returned N', to_jsonb(public.hold_notice_release((select id from zz_h where tag='N'), 'leave'));
insert into zz_r (label, data)
select 'N2 hold N copies after release', jsonb_build_object('copies', (select jsonb_agg(status order by id) from public.task where source_entity_id = (select id from zz_h where tag='N')),
  'note', (select count(*) from public.resident_note where source_task_id in (select id from public.task where source_entity_id = (select id from zz_h where tag='N'))));
update public.resident_hold_event set status = 'closed' where id = (select id from zz_h where tag='O');
insert into zz_r (label, data)
select 'O1 hold O ended with no login: event actors', jsonb_agg((select jsonb_agg(e.actor_id) from public.task_event e where e.task_id = t.id) order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='O');
update public.resident_hold_event set notification_claimed_at = 'infinity' where id = (select id from zz_h where tag='L');
select pg_temp.as_user('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');
select pg_temp.try('L1 Mark notified when the claim time was set to the future by hand', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='L')));
select pg_temp.as_user(null);
insert into public.resident_hold_event (id, resident_id, hold_start, hold_reason, status, payer_alias_id)
select 'eeeeeeee-0000-4000-8000-0000000000bb', c.resident_id, now() - interval '2 hours', 'emergency_room', 'active', c.lt_alias from zz_ctx c;
select pg_temp.as_user('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');
select pg_temp.try('P1 Mark notified on a hold with no copies yet', format('select public.hold_notice_mark_by_hand(%L)', 'eeeeeeee-0000-4000-8000-0000000000bb'));
select pg_temp.as_user(null);

-- ── a new assignee never brings a skipped / closed notice back ──
update public.app_config set value = value || ',56e8c703-491b-4d22-98b5-cb982d92dd1a' where key = 'hold_notice_assignees';
insert into zz_r (label, data)
select 'K1 generator (dry run) after adding a 4th assignee', coalesce(jsonb_agg(jsonb_build_object('hold', (select tag from zz_h where id = g.hold_id), 'action', g.action, 'assignee', g.assignee_email) order by g.hold_id, g.assignee_email), '[]')
  from zz_ctx c, public.generate_hold_notice_tasks(true, c.go + interval '60 hours') g
 where g.hold_id in (select id from zz_h);
update public.app_config set value = replace(value, ',56e8c703-491b-4d22-98b5-cb982d92dd1a', '') where key = 'hold_notice_assignees';

-- LOCAL-ONLY-START
-- hold D deleted (no notice claimed)
delete from public.resident_hold_event where id = (select id from zz_h where tag='D');
insert into zz_r (label, data)
select 'F4 hold D copies after delete', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note) order by t.id)
  from public.task t where t.source_entity_id = (select id from zz_h where tag='D');
-- LOCAL-ONLY-END

insert into zz_r (label, data)
select 'H1 resident notes written', coalesce(jsonb_agg(jsonb_build_object('body', n.body, 'llc', n.llc_id,
         'author', (select email from public.user_profile where id = n.author_user_id)) order by n.body), '[]')
  from public.resident_note n where n.resident_id = (select resident_id from zz_ctx) and n.body ilike '%MasterCare%'
   and n.created_at >= now() - interval '1 minute';
insert into zz_r (label, data)
select 'H2 failure alerts raised by the hold-ended trigger', jsonb_build_object('n', (select count(*) from public.system_alert where alert_type = 'hold_notice_cancel_failed'));
insert into zz_r (label, data)
select 'H3 flags left at the end', jsonb_build_object(
  'rpc', coalesce(current_setting('app.hold_notice_rpc', true), ''),
  'sibling', coalesce(current_setting('app.hold_notice_sibling', true), ''),
  'actor', coalesce(current_setting('app.hold_notice_actor', true), ''));

do $$ begin raise exception 'RESULTS_B: %', (select jsonb_agg(jsonb_build_object('label', label, 'data', data) order by step) from zz_r); end $$;
