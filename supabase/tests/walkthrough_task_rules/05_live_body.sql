-- LIVE rolled-back checks for 20261212167000_walkthrough_task_rules. assemble_live.sh puts: helpers + the migration text + this file + a final DO that ALWAYS raises.
-- Nothing is kept. Real seat-holders are named by id only (no names or e-mail addresses are read or printed). Synthetic rows are inserted INSIDE the batch.
-- maintenance_proof_enabled is never changed (the switch-ON flow is proven on the throwaway cluster only).
insert into public.pf_ids (k, v) values
 ('tl','00e331ef-95d2-4d7a-bed9-96900b569ccf'),('tl2','89ee67c1-c54a-499b-856b-17b54e37dea9'),('hd','56e8c703-491b-4d22-98b5-cb982d92dd1a'),
 ('ex','1648296e-5654-48ce-b713-6ebe983aa84a'),('mem2','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),('am','41e48971-5109-4b7f-b81c-02177f6cf06a'),
 ('ova','bfbe687a-fc4e-4089-a85c-ed788e33f0f2'),('ovb','ee98cddc-9d87-403a-8aca-85ce4a9064f1'),('other','56359539-a9af-4918-92ba-e794e1e776f8'),
 ('h_a','221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc'),('h_b','166ea0df-3c5f-4b19-888f-31013c77e12c');
-- 'other' = an active placement agent (a seat that is neither leadership, an overseer, nor in the Maintenance group)

-- ===== 0. what the batch starts from =====
create table public.pf_before as select
  (select count(*) from public.task) tasks, (select count(*) from public.task_event) events, (select count(*) from public.task_comment) comments,
  (select count(*) from public.system_alert) alerts,
  (select count(*) from public.overseer_urgent_outbox) o1, (select count(*) from public.timesheet_link_dispatch) o2, (select count(*) from public.email_delivery_event) o3,
  (select count(*) from public.invoice_delivery_log) o4, (select count(*) from public.mastercare_report_dispatch) o5, (select count(*) from public.payout_check_list_dispatch) o6,
  (select md5(prosrc) from pg_proc where proname = 'overseer_duty_engine' and pronamespace = 'public'::regnamespace) duty_md5,
  (select value::text from public.overseer_rule where key = 'duty_alerts_enabled') duty_on,
  (select value from public.overseer_portal_settings where key = 'maintenance_proof_enabled') proof_on,
  (select count(*) from public.overseer_repair_state s join public.task t on t.id = s.task_id join public.walkthrough_answer a on a.id = s.answer_id join public.walkthrough_item i on i.id = a.item_id join public.facility f on f.id = t.facility_id) forwarded,
  (select count(*) from public.task where task_type = 'walkthrough_item' and status in ('pending','rework')) open_wt;
select public.pf_expect('BASE: maintenance_proof_enabled is false (it is never touched here)', (select proof_on from public.pf_before), 'false');
select public.pf_expect('BASE: the duty engine is off', (select duty_on from public.pf_before), 'false');
select public.pf_expect('BASE: the new switch exists and is false', (select value::text from public.overseer_rule where key = 'walkthrough_escalation_enabled'), 'false');
select public.pf_expect('BASE: the new cron job exists and is INACTIVE', (select string_agg(active::text, ',') from cron.job where jobname = 'walkthrough-task-escalation-daily'), 'false');
select public.pf_expect('BASE: the duty engine cron job is still inactive', (select string_agg(active::text, ',') from cron.job where jobname = 'overseer-duty-engine-daily'), 'false');
select public.pf_expect('BASE: the four seats are who we think (leadership ids by role, read from live)',
  (select string_agg(r, ',' order by r) from (select (select assigned_role from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email) where up.id = public.pf_id(k) order by fa.created_at, fa.id limit 1) r from (values ('tl'),('tl2'),('hd'),('ex'),('am'),('ova'),('ovb'),('other'),('mem2')) v(k)) s),
  'app_manager,compliance_manager,compliance_manager,executive_director,executive_director,home_director,home_overseer,home_overseer,placement_agent');

-- ===== 1. synthetic rows (inside the batch) =====
insert into public.task (id, task_type, title, status, assigned_to, assigned_by, facility_id, due_date, acceptance_criteria, source)
select gen_random_uuid(), 'walkthrough_item', 'PROOF cancel ' || g, 'pending', public.pf_id('ova'), public.pf_id('ova'), public.pf_id('h_a'), date '2026-12-31', 'proof', 'auto' from generate_series(1, 9) g;
insert into public.pf_ids (k, v) select 'c' || (regexp_replace(title, '\D', '', 'g')), id from public.task where title like 'PROOF cancel %';
insert into public.task (id, task_type, title, status, assigned_to, assigned_by, facility_id, due_date, acceptance_criteria, source) values
 (gen_random_uuid(), 'walkthrough_item', 'PROOF forwarded to the Primary', 'pending', public.pf_id('tl'), public.pf_id('ova'), public.pf_id('h_a'), date '2026-12-31', 'proof', 'auto'),
 (gen_random_uuid(), 'walkthrough_item', 'PROOF already approved', 'approved', public.pf_id('ova'), public.pf_id('ova'), public.pf_id('h_a'), date '2026-12-31', 'proof', 'auto'),
 (gen_random_uuid(), 'manual_task', 'PROOF plain task', 'pending', public.pf_id('ova'), public.pf_id('ova'), public.pf_id('h_a'), date '2026-12-31', 'proof', 'manual');
insert into public.pf_ids (k, v) select case title when 'PROOF forwarded to the Primary' then 'c_prim' when 'PROOF already approved' then 'c_done' else 'c_manual' end, id
  from public.task where title in ('PROOF forwarded to the Primary','PROOF already approved','PROOF plain task');
insert into public.system_alert (alert_type, alert_domain, severity, context_key, title, source_entity_type, source_entity_id)
  values ('walkthrough_repair_unacknowledged', 'walkthrough', 'warning', 'pf:alert-for-c1', 'PROOF alert', 'task', public.pf_id('c1')::text);

-- ===== 2. CANCEL =====
set local role authenticated;
select public.pf_expect('CANCEL direct: the assignee and creator (an overseer) is refused', public.pf_try_cancel('ova', 'c1'), '42501');
select public.pf_expect('CANCEL direct: the Primary (assignee of a forwarded repair) is refused', public.pf_try_cancel('tl', 'c_prim'), '42501');
select public.pf_expect('CANCEL direct: another overseer cannot see the task, so nothing changes (0 rows)', public.pf_try_cancel('ovb', 'c1'), 'no rows');
select public.pf_expect('CANCEL direct: a Team Lead who is not a party sees no row, so nothing changes (0 rows; she uses the function)', public.pf_try_cancel('tl2', 'c1'), 'no rows');
select public.pf_expect('CANCEL direct: a Home Director is refused', public.pf_try_cancel('hd', 'c1'), '42501');
select public.pf_expect('CANCEL direct: an executive is refused', public.pf_try_cancel('ex', 'c1'), '42501');
select public.pf_expect('CANCEL direct: an app manager is refused', public.pf_try_cancel('am', 'c1'), '42501');
select public.pf_expect('CANCEL direct: a placement agent cannot see it, so nothing changes (0 rows)', public.pf_try_cancel('other', 'c1'), 'no rows');
select public.pf_expect('CANCEL fn: an overseer is refused', (public.pf_rpc_cancel('ova', 'c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.pf_expect('CANCEL fn: the other overseer is refused', (public.pf_rpc_cancel('ovb', 'c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.pf_expect('CANCEL fn: a placement agent is refused', (public.pf_rpc_cancel('other', 'c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.pf_expect('CANCEL fn: nobody signed in is refused', (public.pf_rpc_cancel('nobody', 'c1', 'not allowed') ->> 'sqlstate'), '42501');
reset role;
select public.pf_expect('CANCEL: all of those changed nothing', public.pf_status('c1') || '/' || public.pf_status('c_prim'), 'pending/pending');
set local role authenticated;
select public.pf_expect('CANCEL fn: a Team Lead can cancel', (public.pf_rpc_cancel('tl2', 'c1', 'Duplicate of another item') ->> 'ok'), 'true');
select public.pf_expect('CANCEL fn: a Home Director can cancel', (public.pf_rpc_cancel('hd', 'c2', 'Not needed') ->> 'ok'), 'true');
select public.pf_expect('CANCEL fn: an executive can cancel', (public.pf_rpc_cancel('ex', 'c3', 'Not needed') ->> 'ok'), 'true');
select public.pf_expect('CANCEL fn: an app manager can cancel', (public.pf_rpc_cancel('am', 'c4', 'Not needed') ->> 'ok'), 'true');
select public.pf_expect('CANCEL fn: the Primary (who is also a Team Lead on live) can cancel what is assigned to him', (public.pf_rpc_cancel('tl', 'c_prim', 'Handled elsewhere') ->> 'ok'), 'true');
select public.pf_expect('CANCEL fn: a reason is required (blank)', (public.pf_rpc_cancel('tl2', 'c5', '   ') ->> 'ok'), 'false');
select public.pf_expect('CANCEL fn: an already approved task is refused', (public.pf_rpc_cancel('tl2', 'c_done', 'oops') ->> 'error'), 'That task is already closed.');
select public.pf_expect('CANCEL fn: a task that is not a walkthrough task is refused', (public.pf_rpc_cancel('tl2', 'c_manual', 'oops') ->> 'error'), 'That walkthrough task was not found.');
reset role;
select public.pf_expect('CANCEL: the five are cancelled', public.pf_status('c1') || '/' || public.pf_status('c2') || '/' || public.pf_status('c3') || '/' || public.pf_status('c4') || '/' || public.pf_status('c_prim'), 'cancelled/cancelled/cancelled/cancelled/cancelled');
select public.pf_expect('CANCEL: refused ones changed nothing', public.pf_status('c5') || '/' || public.pf_status('c_done') || '/' || public.pf_status('c_manual'), 'pending/approved/pending');
select public.pf_expect('CANCEL: closed_at stamped and the reason kept', (select (closed_at is not null)::text || '/' || review_note from public.task where id = public.pf_id('c1')), 'true/Duplicate of another item');
select public.pf_expect('CANCEL: one event with who-and-why', (select count(*) || '/' || min(detail) from public.task_event where task_id = public.pf_id('c1') and event = 'cancelled'), '1/Cancelled by leadership: Duplicate of another item');
select public.pf_expect('CANCEL: the open alert about it closed', (select (resolved_at is not null)::text || '/' || resolved_by from public.system_alert where context_key = 'pf:alert-for-c1'), 'true/walkthrough_task_cancel');
set local role authenticated;
select public.pf_as(public.pf_id('ova'));
select public.pf_expect('KEEP: the assignee can still change something else on her task (last_activity_at)', public.pf_try(format($q$update public.task set last_activity_at = now() where id = %L$q$, public.pf_id('c6'))), 'ok');
select public.pf_expect('KEEP: ...and approve her own plain item with the switch off, as today', public.pf_try(format($q$update public.task set status = 'approved' where id = %L$q$, public.pf_id('c7'))), 'ok');
select public.pf_expect('KEEP: ...but still cannot change the title (the existing guard)', public.pf_try(format($q$update public.task set title = 'x' where id = %L$q$, public.pf_id('c6'))), '42501');
reset role;
select public.pf_expect('KEEP: a plain (non-walkthrough) task can still be cancelled by a direct write', public.pf_try(format($q$update public.task set status = 'cancelled' where id = %L$q$, public.pf_id('c_manual'))), 'ok');

-- ===== 3. REVIEW SCOPE =====
select public.pf_expect('SCOPE: overseer A: her home yes, the other overseer''s home no, no home no', public.pf_scope('ova'), 'true/false/false');
select public.pf_expect('SCOPE: overseer B: reverse', public.pf_scope('ovb'), 'false/true/false');
select public.pf_expect('SCOPE: Team Lead (also the Maintenance Primary) sees every home', public.pf_scope('tl'), 'true/true/true');
select public.pf_expect('SCOPE: the other Team Lead sees every home', public.pf_scope('tl2'), 'true/true/true');
select public.pf_expect('SCOPE: Home Director sees every home', public.pf_scope('hd'), 'true/true/true');
select public.pf_expect('SCOPE: executive sees every home', public.pf_scope('ex'), 'true/true/true');
select public.pf_expect('SCOPE: a Maintenance backup (executive) sees every home', public.pf_scope('mem2'), 'true/true/true');
select public.pf_expect('SCOPE: app manager sees every home', public.pf_scope('am'), 'true/true/true');
select public.pf_expect('SCOPE: a placement agent sees no home', public.pf_scope('other'), 'false/false/false');
select public.pf_expect('SCOPE: nobody signed in sees no home', public.pf_scope('nobody'), 'false/false/false');
set local role authenticated;
select public.pf_expect('LIST: Team Lead sees all forwarded repairs (count equals the table)', public.pf_list_count('tl'), (select forwarded::text from public.pf_before));
select public.pf_expect('LIST: Home Director sees all', public.pf_list_count('hd'), (select forwarded::text from public.pf_before));
select public.pf_expect('LIST: executive sees all', public.pf_list_count('ex'), (select forwarded::text from public.pf_before));
select public.pf_expect('LIST: app manager sees all', public.pf_list_count('am'), (select forwarded::text from public.pf_before));
select public.pf_expect('LIST: a Maintenance backup sees all', public.pf_list_count('mem2'), (select forwarded::text from public.pf_before));
select public.pf_expect('LIST: overseer A is refused (as before; not shown another home)', public.pf_list_count('ova'), '42501');
select public.pf_expect('LIST: overseer B is refused', public.pf_list_count('ovb'), '42501');
select public.pf_expect('LIST: a placement agent is refused', public.pf_list_count('other'), '42501');
reset role;

-- ===== 4. THE ALERT LINK =====
create table public.pf_link as select s.task_id, t.facility_id from public.overseer_repair_state s join public.task t on t.id = s.task_id
  where t.assigned_to is distinct from public.pf_id('tl2') and t.assigned_by is distinct from public.pf_id('tl2') limit 1;
select public.pf_expect('LINK: a real forwarded repair was found', (select count(*)::text from public.pf_link), '1');
select public.pf_expect('LINK: the review URL for it', (select public.repair_review_url(facility_id, task_id) from public.pf_link),
  (select '/care-home?facility_id=' || facility_id || '&tab=today&repair=' || task_id from public.pf_link));
set local role authenticated;
select public.pf_as(public.pf_id('tl2'));
select public.pf_expect('LINK: the OLD target (/tasks?task=...) shows the Team Lead nothing: she cannot read another person''s task', (select count(*)::text from public.task where id = (select task_id from public.pf_link)), '0');
select public.pf_expect('LINK: the NEW target (the review list on the care-home page) does list that repair for her',
  (select count(*)::text from jsonb_array_elements(public.maintenance_repair_list('all') -> 'repairs') x where (x ->> 'task_id')::uuid = (select task_id from public.pf_link)), '1');
reset role;

-- ===== 5. ESCALATION (in-app only) =====
select public.pf_expect('ESC: switch OFF: a real run writes nothing', (select count(*)::text from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'created'), '0');
-- a synthetic repair that is waiting for review at home A (inside the batch), submitted Thursday 2026-12-10
do $$
begin
  insert into public.walkthrough (client_key, overseer_id, facility_id, status, walkthrough_date, week_start, is_practice)
    values (gen_random_uuid(), public.pf_id('ova'), null, 'submitted', date '2026-12-10', date '2026-12-07', true);  -- walkthrough_practice_ck: a practice walkthrough has no home
  insert into public.task (id, task_type, title, status, assigned_to, assigned_by, facility_id, due_date, acceptance_criteria, source, submitted_at, first_submitted_at)
    values (gen_random_uuid(), 'walkthrough_item', 'PROOF waiting repair', 'submitted', public.pf_id('ova'), public.pf_id('ova'), public.pf_id('h_a'), date '2026-12-10', 'proof', 'auto', timestamptz '2026-12-10 18:00:00+00', timestamptz '2026-12-10 18:00:00+00');
  insert into public.pf_ids (k, v) select 'c_wait', id from public.task where title = 'PROOF waiting repair';
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, task_id)
    select (select id from public.walkthrough where overseer_id = public.pf_id('ova') and is_practice and walkthrough_date = date '2026-12-10' order by created_at desc limit 1),
           'd710ac9c-2719-44a8-b2a0-2fef8c33a90f', 'needs_attention', public.pf_id('c_wait');
exception when others then
  insert into public.pf_res (name, ok, detail) values ('SYNTH: could not insert the waiting repair', false, sqlstate || ' ' || sqlerrm);
end $$;
update public.overseer_rule set value = 'true'::jsonb where key = 'walkthrough_escalation_enabled';
create table public.pf_mid as select
  (select count(*) from public.task) tasks, (select count(*) from public.task_event) events, (select count(*) from public.task_comment) comments,
  (select count(*) from public.overseer_urgent_outbox) o1, (select count(*) from public.timesheet_link_dispatch) o2, (select count(*) from public.email_delivery_event) o3,
  (select count(*) from public.invoice_delivery_log) o4, (select count(*) from public.mastercare_report_dispatch) o5, (select count(*) from public.payout_check_list_dispatch) o6;
-- an independent count of what should be flagged: overdue open tasks per qualifying home
create table public.pf_exp as select f.id facility_id, f.home_number, count(*) n from public.task t join public.facility f on f.id = t.facility_id
  where t.task_type = 'walkthrough_item' and t.status in ('pending','rework') and t.due_date < date '2026-12-11'
    and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$' and f.home_number <> '5' and f.name !~* 'practice' group by f.id, f.home_number;
select public.pf_expect('ESC: the live data has overdue homes to flag (independent count)', (select (count(*) > 0)::text from public.pf_exp), 'true');
-- every row of the dry runs goes into the report
insert into public.pf_res (name, ok, detail) select 'ROW Fri 2026-12-11 dry run: ' || o_action || ' | ' || coalesce(o_kind,'') || ' | ' || coalesce(o_level,'') || ' | home ' || coalesce(o_home,'') || ' | ' || coalesce(o_recipient,'') || ' | ' || coalesce(o_detail,''), true, coalesce(o_key,'')
  from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') order by o_kind, o_level, nullif(regexp_replace(coalesce(o_home,''), '\D', '', 'g'), '')::int;
select public.pf_expect('ESC Fri dry run: day 1 only (Team Lead), no day 2', (select string_agg(distinct o_level, ',') from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_action = 'would create'), 'day1');
select public.pf_expect('ESC Fri dry run: one overdue row per flagged home = the independent count', (select count(*)::text from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_action = 'would create' and o_kind = 'overdue'), (select count(*)::text from public.pf_exp));
select public.pf_expect('ESC Fri dry run: the task counts add up to the independent total', (select sum(regexp_replace(o_detail, '\D', '', 'g')::int)::text from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_action = 'would create' and o_kind = 'overdue'), (select sum(n)::text from public.pf_exp));
select public.pf_expect('ESC Fri dry run: the waiting repair gets one review row', (select count(*)::text from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_action = 'would create' and o_kind = 'review' and o_ref = public.pf_id('c_wait')::text), '1');
select public.pf_expect('ESC Fri dry run: the real forwarded repairs (none waiting) produce no review row', (select count(*)::text from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_kind = 'review'), '1');
insert into public.pf_res (name, ok, detail) select 'ROW Mon 2026-12-14 dry run: ' || o_action || ' | ' || coalesce(o_kind,'') || ' | ' || coalesce(o_level,'') || ' | home ' || coalesce(o_home,'') || ' | ' || coalesce(o_recipient,'') || ' | ' || coalesce(o_detail,''), true, coalesce(o_key,'')
  from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_level = 'day2' order by o_kind, nullif(regexp_replace(coalesce(o_home,''), '\D', '', 'g'), '')::int;
select public.pf_expect('ESC Mon dry run: day 2 goes to the Home Director', (select string_agg(distinct o_recipient, ',') from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_level = 'day2'), 'Home Director (home_director)');
select public.pf_expect('ESC Sat dry run: nothing (not a work day)', (select count(*)::text from public.walkthrough_task_escalation_sweep(true, date '2026-12-12') where o_action = 'would create'), '0');
-- real runs (the switch is on inside this batch only)
select public.pf_expect('ESC Fri real run creates the day 1 rows', (select count(*)::text from public.walkthrough_task_escalation_sweep(false, date '2026-12-11') where o_action = 'created'), ((select count(*) from public.pf_exp) + 1)::text);
select public.pf_expect('ESC Mon real run creates the day 2 rows (day 1 rows already exist)', (select count(*)::text from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'created'), ((select count(*) from public.pf_exp) + 1)::text);
select public.pf_expect('ESC: a second Monday run creates nothing', (select count(*)::text from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'created'), '0');
select public.pf_expect('ESC: the rows are in-app alerts only: no task_id, not promotable, no e-mail path',
  (select count(*) filter (where task_id is null and promotable = false)::text || '/' || count(*)::text from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep'),
  (select (2 * (count(*) + 1))::text || '/' || (2 * (count(*) + 1))::text from public.pf_exp));
select public.pf_expect('ESC: day 1 alerts go to the Team Lead role, day 2 to the Home Director role',
  (select string_agg(distinct right(alert_type, 4) || '=' || assigned_role, ',' order by right(alert_type, 4) || '=' || assigned_role) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep'),
  'day1=compliance_manager,day2=home_director');
select public.pf_expect('ESC: no resident, staff or note text in any alert',
  (select count(*)::text from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep' and (description ~* 'resident' or title ~* 'resident')), '0');
select public.pf_expect('ESC: the waiting repair alert links to the repair review', (select string_agg(distinct action_url, ',') from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep' and source_entity_id = public.pf_id('c_wait')::text),
  '/care-home?facility_id=' || public.pf_id('h_a') || '&tab=today&repair=' || public.pf_id('c_wait'));
select public.pf_expect('ESC: the two real runs added no task, event, comment or outbox/e-mail row of any kind (counts before and after, 9 tables)',
  (select ((select count(*) from public.task) - tasks)::text || '/' || ((select count(*) from public.task_event) - events)::text || '/' || ((select count(*) from public.task_comment) - comments)::text || '/'
     || ((select count(*) from public.overseer_urgent_outbox) - o1)::text || '/' || ((select count(*) from public.timesheet_link_dispatch) - o2)::text || '/' || ((select count(*) from public.email_delivery_event) - o3)::text || '/'
     || ((select count(*) from public.invoice_delivery_log) - o4)::text || '/' || ((select count(*) from public.mastercare_report_dispatch) - o5)::text || '/' || ((select count(*) from public.payout_check_list_dispatch) - o6)::text from public.pf_mid),
  '0/0/0/0/0/0/0/0/0');
-- finishing the work closes the alert
update public.task set status = 'approved', closed_at = now() where id = public.pf_id('c_wait');
select public.pf_expect('ESC: once the waiting repair is approved its two alerts close', (select count(*)::text from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'resolved: no longer true' and o_ref = public.pf_id('c_wait')::text), '2');

-- ===== 6. what must not have moved =====
select public.pf_expect('END: maintenance_proof_enabled still false', (select value from public.overseer_portal_settings where key = 'maintenance_proof_enabled'), 'false');
select public.pf_expect('END: the duty engine function is byte-for-byte unchanged', (select md5(prosrc) from pg_proc where proname = 'overseer_duty_engine' and pronamespace = 'public'::regnamespace), (select duty_md5 from public.pf_before));
select public.pf_expect('END: duty_alerts_enabled still false', (select value::text from public.overseer_rule where key = 'duty_alerts_enabled'), (select duty_on from public.pf_before));
select public.pf_expect('END: the new sweep is not executable by any signed-in login', (select string_agg(r, ',') from (select r from (values ('anon'),('authenticated'),('service_role')) v(r) where has_function_privilege(r, 'public.walkthrough_task_escalation_sweep(boolean,date)', 'execute')) s), null);
select public.pf_expect('END: the cancel function is executable by authenticated and not by anon', has_function_privilege('authenticated', 'public.walkthrough_task_cancel(uuid,text)', 'execute')::text || '/' || has_function_privilege('anon', 'public.walkthrough_task_cancel(uuid,text)', 'execute')::text, 'true/false');
