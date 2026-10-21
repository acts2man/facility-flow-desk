-- Behaviour proofs for 20261021024056_mastercare_hold_notice_tasks.
-- Runs on the local fixture AND, inside a transaction that is always rolled
-- back (it ends by raising), against production data. Results are collected
-- in zz_r and returned in the final error message. Nothing is committed.
create temp table if not exists zz_r (step serial, label text, data jsonb);

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', case when p is null then '' else json_build_object('sub', p, 'role', 'authenticated')::text end, true);
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), true);
$$;

create or replace function pg_temp.try(p_label text, p_sql text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    insert into zz_r (label, data) values (p_label, jsonb_build_object('result', 'ALLOWED'));
  exception when others then
    insert into zz_r (label, data) values (p_label, jsonb_build_object('result', 'REFUSED', 'sqlstate', sqlstate, 'message', sqlerrm));
  end;
end $$;

-- The resident and payer of the newest active Long-Term hold (a real
-- resident on production) are used for the simulated new holds.
create temp table zz_ctx as
select (select e.resident_id from public.resident_hold_event e
         where e.status = 'active' and e.payer_alias_id = '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'
         order by e.hold_start desc limit 1) as resident_id,
       '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'::uuid as lt_alias,
       '4ed10c09-bb96-4097-a3a7-c1602e15a875'::uuid as recup_alias,
       public.hold_notice_go_live() as go;

-- Simulated NEW holds, all starting 1 minute after go-live.
create temp table zz_h (tag text primary key, id uuid);
insert into zz_h
select tag, gen_random_uuid() from unnest(array['A','B','C','D','E','F','G']) tag;

insert into public.resident_hold_event (id, resident_id, hold_start, hold_reason, status, payer_alias_id, payer_alias_canonical)
select h.id, c.resident_id, c.go + interval '1 minute',
       case h.tag when 'G' then 'awol_elopement' else 'emergency_room' end,
       'active',
       case h.tag when 'F' then c.recup_alias else c.lt_alias end,
       case h.tag when 'F' then 'mastercare_recuperative' else 'mastercare_long_term' end
  from zz_h h cross join zz_ctx c;

-- B1: 47 hours after start -> nothing yet
insert into zz_r (label, data)
select 'B1 dry run at start+47h (expect: nothing for the new holds)',
       coalesce(jsonb_agg(to_jsonb(g)), '[]')
  from zz_ctx c, public.generate_hold_notice_tasks(true, c.go + interval '1 minute' + interval '47 hours') g;

-- B2: 49 hours -> A..E would create 3 each; F refused (Recuperative); G refused (reason)
insert into zz_r (label, data)
select 'B2 dry run at start+49h', coalesce(jsonb_agg(jsonb_build_object(
         'hold', (select tag from zz_h where id = g.hold_id), 'action', g.action, 'assignee', g.assignee_email,
         'reviewer', g.reviewer_email, 'due', g.due_date, 'title', g.title)), '[]')
  from zz_ctx c, public.generate_hold_notice_tasks(true, c.go + interval '49 hours') g;

insert into zz_r (label, data)
select 'B3 dry run created nothing', jsonb_build_object('tasks', (select count(*) from public.task where task_type = 'mastercare_hold_notice'));

-- B4: real run
insert into zz_r (label, data)
select 'B4 real run at start+49h (counts by action)', jsonb_object_agg(action, n) from
 (select g.action, count(*) n from zz_ctx c, public.generate_hold_notice_tasks(false, c.go + interval '49 hours') g group by 1) x;

insert into zz_r (label, data)
select 'B5 one created copy for hold A', to_jsonb(t) - 'id' - 'source_entity_id' - 'resident_id' - 'facility_id'
  from (select t.*, (select email from public.user_profile where id = t.assigned_to) assignee,
               (select email from public.user_profile where id = t.reviewer_id) reviewer,
               (select email from public.user_profile where id = t.assigned_by) assigner
          from public.task t
         where t.task_type = 'mastercare_hold_notice' and t.source_entity_id = (select id from zz_h where tag = 'A')
         order by t.assigned_to limit 1) t;

insert into zz_r (label, data)
select 'B6 reviewer per assignee (hold A)', jsonb_agg(jsonb_build_object(
  'assignee', (select email from public.user_profile where id = t.assigned_to),
  'reviewer', (select email from public.user_profile where id = t.reviewer_id),
  'priority', t.priority, 'due', t.due_date, 'status', t.status))
  from public.task t where t.task_type = 'mastercare_hold_notice' and t.source_entity_id = (select id from zz_h where tag = 'A');

insert into zz_r (label, data)
select 'B7 totals after real run', jsonb_build_object(
  'tasks', (select count(*) from public.task where task_type = 'mastercare_hold_notice'),
  'alerts', (select count(*) from public.system_alert where alert_type = 'mastercare_hold_notice_due'),
  'tasks_for_F_recuperative', (select count(*) from public.task where source_entity_id = (select id from zz_h where tag = 'F')),
  'tasks_for_G_awol', (select count(*) from public.task where source_entity_id = (select id from zz_h where tag = 'G')));

insert into zz_r (label, data)
select 'B8 re-run (expect all skipped: already created)', jsonb_object_agg(action, n) from
 (select g.action, count(*) n from zz_ctx c, public.generate_hold_notice_tasks(false, c.go + interval '50 hours') g group by 1) x;

-- Guard: no direct closing / editing / deleting / inserting
create temp table zz_t as
select t.id, (select tag from zz_h where id = t.source_entity_id) tag, t.assigned_to
  from public.task t where t.task_type = 'mastercare_hold_notice';

select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');  -- Esther
select pg_temp.try('C1 Mark done (submitted) on own copy',
  format('update public.task set status = %L where id = %L', 'submitted', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C2 approve while hold not notified',
  format('update public.task set status = %L where id = %L', 'approved', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C3 cancel directly',
  format('update public.task set status = %L where id = %L', 'cancelled', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C4 delete a copy',
  format('delete from public.task where id = %L', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C5 reassign a copy',
  format('update public.task set assigned_to = %L where id = %L', '56e8c703-491b-4d22-98b5-cb982d92dd1a', (select id from zz_t where tag='A' order by id limit 1)));
select pg_temp.try('C6 insert a notice task directly',
  format('insert into public.task (task_type, title, status, assigned_to, source_entity_id) values (%L, %L, %L, %L, %L)',
    'mastercare_hold_notice', 'x', 'pending', '56e8c703-491b-4d22-98b5-cb982d92dd1a', (select id from zz_h where tag='A')));
select pg_temp.try('C7 change task type away',
  format('update public.task set task_type = %L where id = %L', 'general', (select id from zz_t where tag='A' order by id limit 1)));

-- Skip
select pg_temp.as_user('56e8c703-491b-4d22-98b5-cb982d92dd1a');  -- Una, home_director (not allowed)
select pg_temp.try('D1 Skip by a non-assignee', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), 'no'));
select pg_temp.try('D2 Mark notified by a non-assignee', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='B')));
select pg_temp.as_user(null);
select pg_temp.try('D3 Skip with no login', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), 'no'));
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');  -- Esther
select pg_temp.try('D4 Skip with blank reason', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), '   '));
insert into zz_r (label, data)
select 'D5 Skip by Esther with a reason (returns copies closed)',
       jsonb_build_object('closed', public.hold_notice_skip((select id from zz_t where tag='A' order by id limit 1), 'Resident back already; MasterCare called.'));
insert into zz_r (label, data)
select 'D6 hold A copies after Skip', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'events', (select jsonb_agg(jsonb_build_object('event', e.event, 'actor', (select email from public.user_profile where id = e.actor_id), 'detail', e.detail)) from public.task_event e where e.task_id = t.id),
         'open_alerts', (select count(*) from public.system_alert a where a.task_id = t.id and a.resolved_at is null)))
  from public.task t where t.source_entity_id = (select id from zz_h where tag='A');
insert into zz_r (label, data)
select 'D7 hold A itself after Skip', jsonb_build_object('notification_sent', notification_sent, 'sent_at', notification_sent_at, 'method', notification_method, 'status', status)
  from public.resident_hold_event where id = (select id from zz_h where tag='A');
select pg_temp.try('D8 Skip again', format('select public.hold_notice_skip(%L, %L)', (select id from zz_t where tag='A' limit 1), 'again'));
select pg_temp.try('D9 reopen a skipped copy', format('update public.task set status = %L where id = %L', 'pending', (select id from zz_t where tag='A' order by id limit 1)));

-- Mark MasterCare notified by hand (Nina)
select pg_temp.as_user('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0');
insert into zz_r (label, data)
select 'E1 Mark notified by hand by Nina (returns copies closed)', jsonb_build_object('closed', public.hold_notice_mark_by_hand((select id from zz_h where tag='B')));
insert into zz_r (label, data)
select 'E2 hold B after', jsonb_build_object('notification_sent', notification_sent, 'sent_at_set', notification_sent_at is not null, 'method', notification_method, 'status', status, 'hold_end', hold_end)
  from public.resident_hold_event where id = (select id from zz_h where tag='B');
insert into zz_r (label, data)
select 'E3 hold B copies after', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'events', (select count(*) from public.task_event e where e.task_id = t.id)))
  from public.task t where t.source_entity_id = (select id from zz_h where tag='B');
select pg_temp.try('E4 Mark notified again', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='B')));
select pg_temp.try('E5 Mark notified on an old (pre-go-live) hold',
  format('select public.hold_notice_mark_by_hand(%L)', (select id from public.resident_hold_event where status='active' and hold_start < (select go from zz_ctx) order by hold_start desc limit 1)));
select pg_temp.try('E6 Mark notified on the Recuperative hold', format('select public.hold_notice_mark_by_hand(%L)', (select id from zz_h where tag='F')));

-- Hold C returns (the same columns handleReturn writes) before anyone sends
select pg_temp.as_user('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de');
update public.resident_hold_event
   set status = 'returned', hold_end = (select go from zz_ctx) + interval '60 hours', return_notification_sent = false
 where id = (select id from zz_h where tag='C');
insert into zz_r (label, data)
select 'F1 hold C after Mark Returned (billing columns exactly as written)', jsonb_build_object('status', status, 'hold_end', hold_end, 'notification_sent', notification_sent, 'return_notification_sent', return_notification_sent)
  from public.resident_hold_event where id = (select id from zz_h where tag='C');
insert into zz_r (label, data)
select 'F2 hold C copies after return', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'events', (select count(*) from public.task_event e where e.task_id = t.id)))
  from public.task t where t.source_entity_id = (select id from zz_h where tag='C');
insert into zz_r (label, data)
select 'F3 return check on hold C (expect refused: no leave notice)', to_jsonb(public.hold_notice_check((select id from zz_h where tag='C'), 'return'));

-- Hold D deleted
delete from public.resident_hold_event where id = (select id from zz_h where tag='D');
insert into zz_r (label, data)
select 'F4 hold D copies after delete', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note))
  from public.task t where t.source_entity_id = (select id from zz_h where tag='D');

-- Hold E: what the send function will do (service role: no login)
select pg_temp.as_user(null);
update public.resident_hold_event set notification_sent = true where id = (select id from zz_h where tag='E') and notification_sent = false;
select pg_temp.try('G1 approve while claimed but notification_sent_at still empty',
  format('update public.task set status = %L where id = %L', 'approved', (select id from zz_t where tag='E' order by id limit 1)));
update public.resident_hold_event set notification_sent_at = now(), notification_method = 'crm' where id = (select id from zz_h where tag='E');
update public.task set status = 'approved', reviewed_at = now(), closed_at = now(), review_note = 'Sent to MasterCare by Esther Waqalala'
 where id = (select id from zz_t where tag='E' order by id limit 1);
insert into zz_r (label, data)
select 'G2 hold E copies after one copy approved by send', jsonb_agg(jsonb_build_object('status', t.status, 'note', t.review_note,
         'events', (select count(*) from public.task_event e where e.task_id = t.id),
         'open_alerts', (select count(*) from public.system_alert a where a.task_id = t.id and a.resolved_at is null)))
  from public.task t where t.source_entity_id = (select id from zz_h where tag='E');
update public.resident_hold_event set status = 'returned', hold_end = (select go from zz_ctx) + interval '70 hours' where id = (select id from zz_h where tag='E');
insert into zz_r (label, data)
select 'G3 checks on hold E after return', jsonb_build_object(
  'return', public.hold_notice_check((select id from zz_h where tag='E'), 'return'),
  'leave', public.hold_notice_check((select id from zz_h where tag='E'), 'leave'));
insert into zz_r (label, data)
select 'G4 checks on Recuperative hold F', jsonb_build_object(
  'leave', public.hold_notice_check((select id from zz_h where tag='F'), 'leave', (select go from zz_ctx) + interval '49 hours'),
  'return', public.hold_notice_check((select id from zz_h where tag='F'), 'return'));

insert into zz_r (label, data)
select 'H1 resident notes written', coalesce(jsonb_agg(jsonb_build_object('type', n.note_type, 'body', n.body, 'llc', n.llc_id,
         'author', (select email from public.user_profile where id = n.author_user_id)) order by n.created_at, n.body), '[]')
  from public.resident_note n where n.resident_id = (select resident_id from zz_ctx) and n.body ilike '%MasterCare%'
   and n.created_at >= now() - interval '1 minute';
insert into zz_r (label, data)
select 'H2 failure alerts raised by the hold-ended trigger', jsonb_build_object('n', (select count(*) from public.system_alert where alert_type = 'hold_notice_cancel_failed'));

do $$ begin raise exception 'RESULTS_B: %', (select jsonb_agg(jsonb_build_object('label', label, 'data', data) order by step) from zz_r); end $$;
