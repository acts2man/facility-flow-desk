-- Portable checks for 20261212190600_walkthrough_task_rules. Runs on the throwaway cluster AND (unchanged) inside the rolled-back batch on live.
-- Every id comes from public.pid(name); every line is PASS or FAIL with what was observed. One transaction, ends in ROLLBACK (or RAISE on live).
-- The caller has already: applied the migration, loaded public.proof_ids, and created chk / as_user / try / js / cnt / expect.
-- Dates: 2026-12-10 is the Thursday that has passed; Friday 2026-12-11 is work day 1 after it; Monday 2026-12-14 is work day 2.

-- ============================================================ 1. ESCALATION (in-app only)
reset role;
select public.expect('ESC: switch is seeded OFF', (select value::text from public.overseer_rule where key = 'walkthrough_escalation_enabled'), 'false');
select public.expect('ESC: switch helper says off', (select public.walkthrough_escalation__on())::text, 'false');

-- take a "before" count of everything that could carry an e-mail, and of tasks / task events (the sweep must add none)
create temp table _before as select
  (select count(*) from public.overseer_urgent_outbox) outbox, (select count(*) from public.timesheet_link_dispatch) link_dispatch,
  (select count(*) from public.email_delivery_event) email_events, (select count(*) from public.task) tasks, (select count(*) from public.task_event) events,
  (select count(*) from public.system_alert) alerts;

-- Saturday: nothing to do
select public.expect('ESC: a Saturday is "not a work day"', (select string_agg(o_action, ' | ' order by o_action) from public.walkthrough_task_escalation_sweep(true, date '2026-12-12') where o_action like 'not a work day%'), 'not a work day: nothing to do');
select public.expect('ESC: a Saturday would create nothing', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-12') where o_action = 'would create')::text, '0');

-- Friday (work day 1): switch OFF dry run = a note + only the day 1 rows (2 homes overdue + 2 repairs waiting = 4), no day 2
select public.expect('ESC: Friday dry run, switch off: a note first', (select o_action from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') limit 1), 'note: walkthrough_escalation_enabled is OFF; this shows what a run would create once it is on');
select public.expect('ESC: Friday dry run: 4 would-create rows (2 homes overdue, 2 repairs waiting)', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_action = 'would create')::text, '4');
select public.expect('ESC: Friday dry run: no day 2 yet', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_level = 'day2')::text, '0');
select public.expect('ESC: Friday: day 1 goes to the Team Lead (read from late_alert)', (select string_agg(distinct o_recipient, ',') from public.walkthrough_task_escalation_sweep(true, date '2026-12-11') where o_level = 'day1'), 'Team Lead (compliance_manager)');
-- Monday (work day 2): 2 levels x (2 homes + 2 repairs) = 8
select public.expect('ESC: Monday dry run: 8 would-create rows', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_action = 'would create')::text, '8');
select public.expect('ESC: Monday: day 2 goes to the Home Director (read from late_alert)', (select string_agg(distinct o_recipient, ',') from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_level = 'day2'), 'Home Director (home_director)');
select public.expect('ESC: the overdue count per home is a count of the right tasks (home 7: 5, home 8: 2)',
  (select string_agg(o_home || '=' || o_detail, ',' order by o_home::int) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_kind = 'overdue' and o_level = 'day1'),
  '7=5 task(s),8=2 task(s)');
select public.expect('ESC: before the start week, a task past its Thursday does not count (old task not in any count)',
  (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_detail like '%task(s)' and o_due < date '2026-12-07')::text, '0');
select public.expect('ESC: home 5 is left out', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_home = '5')::text, '0');
select public.expect('ESC: a task that is not a walkthrough task never counts (home 7 stays at 5)',
  (select o_detail from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_kind = 'overdue' and o_level = 'day1' and o_home = '7'), '5 task(s)');

-- the real run with the switch OFF writes nothing
select public.expect('ESC: real run with the switch off says disabled', (select o_action from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') limit 1), 'disabled: walkthrough_escalation_enabled is off, nothing written');
select public.expect('ESC: ...and wrote no alert', (select count(*) - (select alerts from _before) from public.system_alert)::text, '0');
select public.expect('ESC: a dry run writes nothing either', (select count(*) - (select alerts from _before) from public.system_alert)::text, '0');

-- who may call it: no signed-in login
set local role authenticated; select public.as_user(public.pid('tl'));
select public.expect('ESC: a Team Lead cannot call the sweep', (public.js($q$select * from public.walkthrough_task_escalation_sweep(true)$q$) ->> 'sqlstate'), '42501');
select public.as_user(public.pid('ex'));
select public.expect('ESC: an executive cannot call the sweep either', (public.js($q$select * from public.walkthrough_task_escalation_sweep(true)$q$) ->> 'sqlstate'), '42501');
reset role;

-- turn it on (inside this transaction only) and run for real on Monday
update public.overseer_rule set value = 'true'::jsonb where key = 'walkthrough_escalation_enabled';
select public.expect('ESC: real run, switch on, Monday: 8 created', (select count(*) from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'created')::text, '8');
select public.expect('ESC: exactly 8 new alerts, all raised by the sweep', (select count(*) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep')::text, '8');
select public.expect('ESC: 4 overdue alerts + 4 review alerts', (select count(*) filter (where alert_type like 'walkthrough_task_late_day%') || '+' || count(*) filter (where alert_type like 'repair_review_late_day%') from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep'), '4+4');
select public.expect('ESC: no alert carries a task id (nothing can e-mail it) and none is promotable',
  (select count(*) filter (where task_id is not null or promotable is distinct from false) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep')::text, '0');
select public.expect('ESC: day 1 alerts are addressed to compliance_manager only, day 2 to home_director only',
  (select string_agg(distinct right(alert_type, 4) || ':' || assigned_role || ':' || array_to_string(notify_roles, '/'), ',' order by right(alert_type, 4) || ':' || assigned_role || ':' || array_to_string(notify_roles, '/')) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep'),
  'day1:compliance_manager:compliance_manager,day2:home_director:home_director');
select public.expect('ESC: no alert is addressed to one person', (select count(*) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep' and assigned_to_user_id is not null)::text, '0');
select public.expect('ESC: overdue alerts open the home''s Today tab',
  (select count(*) from public.system_alert where alert_type like 'walkthrough_task_late_day%' and triggered_by_action = 'walkthrough_task_escalation_sweep' and action_url = '/care-home?facility_id=' || facility_id::text || '&tab=today')::text, '4');
select public.expect('ESC: review alerts open the repair review (the same link the submit alert uses)',
  (select count(*) from public.system_alert where alert_type like 'repair_review_late_day%' and action_url = public.repair_review_url(facility_id, source_entity_id::uuid))::text, '4');
select public.expect('ESC: no alert text holds a note or a resident name (titles and descriptions use only the home, the count and the date)',
  (select count(*) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep' and (description ~* 'resident|For:' or title ~* 'resident'))::text, '0');
-- no e-mail, no task, no outbox
select public.expect('ESC: no e-mail-bearing row was written (urgent outbox, link dispatch, delivery events)',
  (select (select count(*) from public.overseer_urgent_outbox) - outbox + (select count(*) from public.timesheet_link_dispatch) - link_dispatch + (select count(*) from public.email_delivery_event) - email_events from _before)::text, '0');
select public.expect('ESC: no task and no task event was created', (select (select count(*) from public.task) - tasks + (select count(*) from public.task_event) - events from _before)::text, '0');
-- a second run changes nothing
select public.expect('ESC: a second real run creates nothing', (select count(*) from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'created')::text, '0');
select public.expect('ESC: ...and reports the 8 as already created', (select count(*) from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'skipped: already created')::text, '8');
-- a person who resolved one in the Alert Center is not re-alerted
update public.system_alert set resolved_at = now(), resolved_by = 'someone' where context_key like 'walkthrough_escalation:overdue:day1:2026-12-10:' || public.pid('h8')::text;
select public.expect('ESC: a resolved alert is not raised again', (select count(*) from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'created')::text, '0');

-- the ladder is read from the rule, not typed
update public.overseer_rule set value = jsonb_set(value, '{day1_role}', '"executive_director"') where key = 'late_alert';
select public.expect('ESC: changing late_alert.day1_role changes who day 1 goes to', (select string_agg(distinct o_recipient, ',') from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_level = 'day1'), 'Team Lead (executive_director)');
update public.overseer_rule set value = jsonb_set(value, '{day2_role}', '"no_such_role"') where key = 'late_alert';
select public.expect('ESC: a day 2 role nobody holds gives a warning and no day 2 rows',
  (select count(*) filter (where o_action like 'warning: nobody active holds the day 2 role%') || '/' || count(*) filter (where o_level = 'day2') from public.walkthrough_task_escalation_sweep(true, date '2026-12-14')), '1/0');
update public.overseer_rule set value = '{"day1_role":"compliance_manager","day2_role":"home_director","day1_label":"Team Lead","day1_scope":"all","day2_label":"Home Director","day2_scope":"all"}'::jsonb where key = 'late_alert';
update public.overseer_rule set value = '"2026-12-14"'::jsonb where key = 'walkthrough_late_start_week';
select public.expect('ESC: the start-week gate is read from the rule (gate moved past the due week: no overdue rows)', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-15') where o_kind = 'overdue' and o_action like 'would create')::text, '0');
update public.overseer_rule set value = '"2026-12-07"'::jsonb where key = 'walkthrough_late_start_week';

-- finishing the work closes the alert: approve both home 8 overdue tasks, approve the home 8 repair that was waiting
update public.task set status = 'approved', closed_at = now() where id in (public.pid('t_ovb'), public.pid('t_ref8'));
update public.task set status = 'approved', closed_at = now() where id = public.pid('t_sub8');
select public.expect('ESC: after the work is done, the sweep closes its own alerts (home 8 day 2 overdue + 2 review alerts + the already-resolved one stays)',
  (select count(*) from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'resolved: no longer true')::text, '3');
select public.expect('ESC: a repair that was approved is not escalated any more (no row at all for it)', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_ref = public.pid('t_sub8')::text)::text, '0');
select public.expect('ESC: a waiting repair at home 5 is never escalated', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_ref = public.pid('t_sub5')::text)::text, '0');
select public.expect('ESC: home 7 alerts are still open', (select count(*) from public.system_alert where triggered_by_action = 'walkthrough_task_escalation_sweep' and resolved_at is null and facility_id = public.pid('h7'))::text, '4');
-- a repair sent back and submitted again is a new submission: new alerts, the old ones close
update public.task set status = 'rework' where id = public.pid('t_sub7');
insert into public.maintenance_proof_review (task_id, decision, reviewer_id, note) values (public.pid('t_sub7'), 'sent_back', public.pid('tl'), 'fix it');
update public.task set status = 'submitted', submitted_at = '2026-12-14 17:00:00+00' where id = public.pid('t_sub7');
select public.expect('ESC: a re-submitted repair resolves the old two alerts', (select count(*) from public.walkthrough_task_escalation_sweep(false, date '2026-12-14') where o_action = 'resolved: no longer true')::text, '2');
select public.expect('ESC: ...and counts from the new submission date (no review alert yet on the same day)', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-14') where o_kind = 'review' and o_action = 'would create')::text, '0');
select public.expect('ESC: ...day 1 of the new submission is the next work day', (select count(*) from public.walkthrough_task_escalation_sweep(true, date '2026-12-15') where o_kind = 'review' and o_level = 'day1' and o_action = 'would create')::text, '1');
select public.expect('ESC: the sweep still created no task and no outbox row',
  (select (select count(*) from public.task) - tasks + (select count(*) from public.overseer_urgent_outbox) - outbox + (select count(*) from public.email_delivery_event) - email_events from _before)::text, '0');
update public.task set status = 'pending' where id = public.pid('t_sub7');   -- put it back for the later checks
update public.overseer_rule set value = 'false'::jsonb where key = 'walkthrough_escalation_enabled';

-- ============================================================ 2. REVIEW SCOPE (database side)
-- who may see which home, by the one helper the two review lists use (called as the owner with the seat's login set: it is internal)
reset role;
create or replace function public.proof_scope(p_seat text) returns text language plpgsql as $$
begin
  if p_seat = 'nobody' then perform set_config('request.jwt.claim.sub', '', true); else perform public.as_user(public.pid(p_seat)); end if;
  return public.maintenance_review_scope_ok(public.pid('h7'))::text || '/' || public.maintenance_review_scope_ok(public.pid('h8'))::text || '/' || public.maintenance_review_scope_ok(null)::text;
end $$;
select public.expect('SCOPE: Team Lead sees every home', public.proof_scope('tl'), 'true/true/true');
select public.expect('SCOPE: Home Director sees every home', public.proof_scope('hd'), 'true/true/true');
select public.expect('SCOPE: executive sees every home', public.proof_scope('ex'), 'true/true/true');
select public.expect('SCOPE: app manager sees every home', public.proof_scope('am'), 'true/true/true');
select public.expect('SCOPE: the Maintenance Primary sees every home', public.proof_scope('prim'), 'true/true/true');
select public.expect('SCOPE: a Maintenance backup sees every home', public.proof_scope('mem2'), 'true/true/true');
select public.expect('SCOPE: an overseer who is ALSO a Maintenance backup keeps the Maintenance access (every home)', public.proof_scope('ovm'), 'true/true/true');
select public.expect('SCOPE: overseer A sees only home 7 (and not "no home")', public.proof_scope('ova'), 'true/false/false');
select public.expect('SCOPE: overseer B sees only home 8 (and not "no home")', public.proof_scope('ovb'), 'false/true/false');
select public.expect('SCOPE: a caregiver sees no home', public.proof_scope('cg'), 'false/false/false');
select public.expect('SCOPE: nobody signed in sees no home', public.proof_scope('nobody'), 'false/false/false');

-- the repairs list (forwarded repairs only: 3 of them, at homes 7, 7 and 8)
create or replace function public.proof_list(p_seat text) returns text language plpgsql as $$
declare r jsonb;
begin
  perform public.as_user(public.pid(p_seat));
  r := public.js($q$select public.maintenance_repair_list('all')$q$);
  if r ? 'sqlstate' then return r ->> 'sqlstate'; end if;
  return (jsonb_array_length(r -> 'repairs'))::text || ':' || coalesce((select string_agg(distinct x ->> 'home_number', ',' order by x ->> 'home_number') from jsonb_array_elements(r -> 'repairs') x), '');
end $$;
set local role authenticated;
select public.expect('SCOPE: Team Lead sees repairs at every home', public.proof_list('tl'), '3:7,8');
select public.expect('SCOPE: Home Director sees repairs at every home', public.proof_list('hd'), '3:7,8');
select public.expect('SCOPE: executive sees repairs at every home', public.proof_list('ex'), '3:7,8');
select public.expect('SCOPE: app manager sees repairs at every home', public.proof_list('am'), '3:7,8');
select public.expect('SCOPE: the Maintenance Primary sees repairs at every home', public.proof_list('prim'), '3:7,8');
select public.expect('SCOPE: a Maintenance backup sees repairs at every home', public.proof_list('mem2'), '3:7,8');
select public.expect('SCOPE: overseer + backup sees repairs at every home (member access kept)', public.proof_list('ovm'), '3:7,8');
select public.expect('SCOPE: an overseer who is only an overseer is refused the list (as before), not shown another home', public.proof_list('ova'), '42501');
select public.expect('SCOPE: ...the other overseer too', public.proof_list('ovb'), '42501');
select public.expect('SCOPE: a caregiver is refused the list', public.proof_list('cg'), '42501');
reset role;

-- ============================================================ 3. CANCEL (leadership only)
create or replace function public.proof_try_cancel(p_seat text, p_task text) returns text language plpgsql as $$
begin
  perform public.as_user(public.pid(p_seat));
  return public.try(format($q$update public.task set status = 'cancelled' where id = %L$q$, public.pid(p_task)));
end $$;
create or replace function public.proof_rpc_cancel(p_seat text, p_task text, p_reason text) returns jsonb language plpgsql as $$
begin
  if p_seat = 'nobody' then perform set_config('request.jwt.claim.sub', '', true); else perform public.as_user(public.pid(p_seat)); end if;
  return public.js(format($q$select public.walkthrough_task_cancel(%L, %L)$q$, public.pid(p_task), p_reason));
end $$;
create or replace function public.proof_status(p_task text) returns text language sql as $$ select status from public.task where id = public.pid(p_task) $$;

set local role authenticated;
select public.expect('CANCEL: the assignee (an overseer, also the creator) cannot cancel her own task by a direct write', public.proof_try_cancel('ova', 't_self'), '42501');
select public.expect('CANCEL: the Maintenance Primary (assignee of a forwarded repair) cannot cancel it', public.proof_try_cancel('prim', 't_ref7'), '42501');
select public.expect('CANCEL: the creator of a forwarded repair cannot cancel it (not the assignee)', public.proof_try_cancel('ova', 't_ref7'), '42501');
select public.expect('CANCEL: another overseer cannot', public.proof_try_cancel('ovb', 't_self'), '42501');
select public.expect('CANCEL: a Team Lead cannot cancel by a direct write (she uses the function)', public.proof_try_cancel('tl', 't_self'), '42501');
select public.expect('CANCEL: a Home Director cannot by a direct write', public.proof_try_cancel('hd', 't_self'), '42501');
select public.expect('CANCEL: an executive cannot by a direct write', public.proof_try_cancel('ex', 't_self'), '42501');
select public.expect('CANCEL: an app manager cannot by a direct write', public.proof_try_cancel('am', 't_self'), '42501');
select public.expect('CANCEL: a caregiver cannot', public.proof_try_cancel('cg', 't_self'), '42501');
reset role;
select public.expect('CANCEL: none of those changed the task', public.proof_status('t_self') || '/' || public.proof_status('t_ref7'), 'pending/pending');

-- the function: refused for everyone who is not leadership
set local role authenticated;
select public.expect('CANCEL fn: an overseer is refused', (public.proof_rpc_cancel('ova', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.expect('CANCEL fn: the other overseer is refused', (public.proof_rpc_cancel('ovb', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.expect('CANCEL fn: an overseer who is also a Maintenance backup is refused (backup is not leadership)', (public.proof_rpc_cancel('ovm', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.expect('CANCEL fn: the Maintenance Primary (home admin seat) is refused', (public.proof_rpc_cancel('prim', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.expect('CANCEL fn: a Maintenance backup is refused', (public.proof_rpc_cancel('mem2', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.expect('CANCEL fn: a caregiver is refused', (public.proof_rpc_cancel('cg', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
select public.expect('CANCEL fn: nobody signed in is refused', (public.proof_rpc_cancel('nobody', 't_c1', 'not allowed') ->> 'sqlstate'), '42501');
reset role;
select public.expect('CANCEL fn: the refusals changed nothing', public.proof_status('t_c1'), 'pending');

-- leadership succeeds: Team Lead, Home Director, executive, app manager
set local role authenticated;
select public.expect('CANCEL fn: a Team Lead can cancel', (public.proof_rpc_cancel('tl', 't_c1', 'Duplicate of another item') ->> 'ok'), 'true');
select public.expect('CANCEL fn: a Home Director can cancel', (public.proof_rpc_cancel('hd', 't_c2', 'Not needed') ->> 'ok'), 'true');
select public.expect('CANCEL fn: an executive can cancel', (public.proof_rpc_cancel('ex', 't_c3', 'Not needed') ->> 'ok'), 'true');
select public.expect('CANCEL fn: an app manager can cancel', (public.proof_rpc_cancel('am', 't_c4', 'Not needed') ->> 'ok'), 'true');
reset role;
select public.expect('CANCEL fn: the four are cancelled', public.proof_status('t_c1') || '/' || public.proof_status('t_c2') || '/' || public.proof_status('t_c3') || '/' || public.proof_status('t_c4'), 'cancelled/cancelled/cancelled/cancelled');
select public.expect('CANCEL fn: closed_at is stamped and the reason is kept', (select (closed_at is not null)::text || '/' || review_note from public.task where id = public.pid('t_c1')), 'true/Duplicate of another item');
select public.expect('CANCEL fn: one task event records who and why', (select count(*) || '/' || min(detail) from public.task_event where task_id = public.pid('t_c1') and event = 'cancelled'), '1/Cancelled by leadership: Duplicate of another item');
select public.expect('CANCEL fn: an open alert about that task closed with it', (select (resolved_at is not null)::text || '/' || resolved_by from public.system_alert where context_key = 'seed:alert-for-c1'), 'true/walkthrough_task_cancel');

-- refusals that are not permission problems
set local role authenticated;
select public.expect('CANCEL fn: a reason is required (blank)', (public.proof_rpc_cancel('tl', 't_c5', '   ') ->> 'ok'), 'false');
select public.expect('CANCEL fn: a reason is required (too short)', (public.proof_rpc_cancel('tl', 't_c5', 'x') ->> 'ok'), 'false');
select public.expect('CANCEL fn: an already approved task is refused', (public.proof_rpc_cancel('tl', 't_done', 'oops') ->> 'ok') || '/' || (public.proof_rpc_cancel('tl', 't_done', 'oops') ->> 'error'), 'false/That task is already closed.');
select public.expect('CANCEL fn: a task that is not a walkthrough task is refused', (public.proof_rpc_cancel('tl', 't_manual', 'oops') ->> 'error'), 'That walkthrough task was not found.');
select public.expect('CANCEL fn: cancelling twice is refused', (public.proof_rpc_cancel('tl', 't_c1', 'again') ->> 'ok'), 'false');
reset role;
select public.expect('CANCEL fn: the refused ones changed nothing', public.proof_status('t_c5') || '/' || public.proof_status('t_done') || '/' || public.proof_status('t_manual'), 'pending/approved/pending');
-- a waiting (submitted) repair and a forwarded repair can be cancelled by leadership
update public.task set status = 'submitted', submitted_at = now() where id = public.pid('t_c7');
set local role authenticated;
select public.expect('CANCEL fn: leadership can cancel a repair that is waiting for review', (public.proof_rpc_cancel('hd', 't_c7', 'Resolved by the vendor') ->> 'ok'), 'true');
select public.expect('CANCEL fn: leadership can cancel a forwarded repair', (public.proof_rpc_cancel('tl', 't_mem2', 'Wrong home') ->> 'ok'), 'true');
select public.expect('CANCEL fn: the repairs list shows the cancelled repair as closed (with the one section 1 approved)',
  (select string_agg(right(x ->> 'task_id', 2) || ':' || (x ->> 'status'), ',') from jsonb_array_elements(public.js($q$select public.maintenance_repair_list('closed')$q$) -> 'repairs') x), '06:cancelled,09:approved');
reset role;

-- what is NOT changed by the rule
set local role authenticated; select public.as_user(public.pid('ova'));
select public.expect('KEEP: the assignee can still make another status change (approve her own plain task, switch off)', public.try(format($q$update public.task set status = 'approved' where id = %L$q$, public.pid('t_c6'))), 'ok');
select public.expect('KEEP: the assignee still cannot change the title (the existing guard)', public.try(format($q$update public.task set title = 'x' where id = %L$q$, public.pid('t_self'))), '42501');
reset role;
select public.expect('KEEP: a writer that is not a signed-in login (a scheduled job, a definer function) can still cancel', public.try(format($q$update public.task set status = 'cancelled' where id = %L$q$, public.pid('t_c5'))), 'ok');
select public.expect('KEEP: ...and the task is cancelled', public.proof_status('t_c5'), 'cancelled');

-- ============================================================ the alert-closing job must not cancel a walkthrough task either
-- Any signed-in login can write a system_alert row. An overseer writes a RESOLVED alert that points at her own task; the cron job then runs
-- resolve_alert_tasks() as the table owner (the guard lets owners through). It must leave a walkthrough task alone and still close any other.
reset role;
insert into public.system_alert (alert_type, alert_domain, severity, context_key, title, task_id, resolved_at)
  select 'seed_resolved', 'walkthrough', 'info', 'seed:resolved-wt', 'seed', public.pid('t_self'), now();
insert into public.system_alert (alert_type, alert_domain, severity, context_key, title, task_id, resolved_at)
  select 'seed_resolved', 'walkthrough', 'info', 'seed:resolved-manual', 'seed', public.pid('t_manual'), now();
select public.expect('RESOLVE: the alert-closing job leaves a walkthrough task whose alert was resolved alone', (select public.resolve_alert_tasks() >= 1)::text, 'true');
select public.expect('RESOLVE: ...the walkthrough task is still open', public.proof_status('t_self'), 'pending');
select public.expect('RESOLVE: ...and it still closes an ordinary task as before', public.proof_status('t_manual'), 'cancelled');
