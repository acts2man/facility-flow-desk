-- 20261207002800_overseer_task_extension_requests: the proof. One transaction; it ALWAYS ends in ROLLBACK, so nothing persists.
-- Requirement numbers in the check names are the owner's list: (1) no due-date change by any route, (2) one request with date + 20-500
-- char reason, (3) approver by role approves / declines, (4) approval applies date + stamps + clears reminders + DB-written event,
-- (5) second request refused, (6) walkthrough_item and mar_check_item stay locked exactly as today.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
begin;
\o /dev/null

create function proof.req(p_label text) returns uuid language plpgsql volatile as $$
declare r uuid; begin select id into r from public.task_extension_request where task_id = proof.id(p_label); return r; end $$;
create function proof.task_val(p_label text, p_col text) returns text language plpgsql volatile as $$
declare v text; begin execute format('select %I::text from public.task where id = %L', p_col, proof.id(p_label)) into v; return v; end $$;
create function proof.n_events(p_label text, p_event text) returns int language sql volatile as $$
  select count(*)::int from public.task_event where task_id = proof.id(p_label) and event = p_event $$;
-- Run a one-value query in its OWN snapshot: a subselect inside the same statement as a modifying proof.call() would not see the change.
create function proof.q(p_sql text) returns text language plpgsql volatile as $$
declare v text; begin execute p_sql into v; return v; end $$;
create function proof.baseline(p_label text) returns text language sql stable as $$
  select result from proof.attempts where phase = 'before' and label = p_label order by seq desc limit 1 $$;

-- ═══ (1) an overseer cannot change due_date on her own task, by any route ══════════════════════════════════════════════════
select proof.rec('(1) BASELINE (before the migration) the hole existed: overseer could move her own due date through the API',
  proof.baseline('ovs1 edits her own ordinary task due date') = 'ok:1', proof.baseline('ovs1 edits her own ordinary task due date'));
select proof.rec('(1a) direct API: overseer UPDATE of due_date on her own ordinary task is refused (42501)',
  proof.attempt('after','1a', proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_a'))) like 'err:42501%');
select proof.rec('(1a) ... and the due date really did not move',
  proof.task_val('t_a','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 3)::text);
select proof.rec('(1b) she cannot dodge it by also clearing original_due_date',
  proof.attempt('after','1b', proof.id('ovs1'), format('update public.task set due_date = due_date + 5, original_due_date = null where id = %L', proof.id('t_a'))) like 'err:42501%');
select proof.rec('(1c) she cannot write original_due_date alone',
  proof.attempt('after','1c', proof.id('ovs1'), format('update public.task set original_due_date = current_date where id = %L', proof.id('t_a'))) like 'err:42501%');
select proof.rec('(1d) bulk UPDATE over every task assigned to her is refused too',
  proof.attempt('after','1d', proof.id('ovs1'), format('update public.task set due_date = due_date + 1 where assigned_to = %L', proof.id('ovs1'))) like 'err:42501%');
select proof.rec('(1e) not over-blocked: she can still edit another field of her own task',
  proof.attempt('after','1e', proof.id('ovs1'), format('update public.task set description = ''note'' where id = %L', proof.id('t_a'))) = 'ok:1');
select proof.rec('(1f) not over-blocked: re-saving the SAME due date is a no-op, allowed',
  proof.attempt('after','1f', proof.id('ovs1'), format('update public.task set due_date = due_date where id = %L', proof.id('t_a'))) = 'ok:1');
select proof.rec('(1g) she cannot go through the request table either: client INSERT refused',
  proof.attempt('after','1g', proof.id('ovs1'), format('insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason) values (%L, %L, current_date + 30, current_date, %L)', proof.id('t_a'), proof.id('ovs1'), repeat('x', 30))) like 'err:42501%');
select proof.rec('(1h) ... client UPDATE and DELETE of the request table refused',
  proof.attempt('after','1h1', proof.id('nina'), 'update public.task_extension_request set status = ''approved''') like 'err:42501%'
  and proof.attempt('after','1h2', proof.id('nina'), 'delete from public.task_extension_request') like 'err:42501%');
select proof.rec('(1i) scope unchanged: a NON-overseer assignee edits her own due date as today, and nothing is stamped',
  proof.attempt('after','1i', proof.id('cg'), format('update public.task set due_date = due_date + 2 where id = %L', proof.id('t_h'))) = 'ok:1'
  and proof.task_val('t_h','original_due_date') is null);
select proof.rec('(1j) exec editing an overseer''s task stays as today (allowed) and the database stamps the original date once',
  proof.attempt('after','1j1', proof.id('nina'), format('update public.task set due_date = due_date + 1 where id = %L', proof.id('t_ex'))) = 'ok:1'
  and proof.task_val('t_ex','original_due_date') = ((now() at time zone 'America/Los_Angeles')::date + 6)::text
  and proof.task_val('t_ex','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 7)::text);
select proof.rec('(1j) ... a second exec edit does NOT move the stamp (first change only)',
  proof.attempt('after','1j2', proof.id('nina'), format('update public.task set due_date = due_date + 1 where id = %L', proof.id('t_ex'))) = 'ok:1'
  and proof.task_val('t_ex','original_due_date') = ((now() at time zone 'America/Los_Angeles')::date + 6)::text);
select proof.rec('(1k) a signed-in login cannot forge original_due_date (exec tries to rewrite it)',
  proof.attempt('after','1k', proof.id('nina'), format('update public.task set original_due_date = current_date where id = %L', proof.id('t_ex'))) like 'err:42501%');

-- the past_due_timesheets hole
select proof.rec('(1l) BASELINE the past_due_timesheets hole existed: an executive could move that due date',
  proof.baseline('nina edits the past-due list due date') = 'ok:1');
select proof.rec('(1l) now refused for an executive (42501)',
  proof.attempt('after','1l1', proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_p'))) like 'err:42501%');
select proof.rec('(1l) ... and for the overseer it belongs to',
  proof.attempt('after','1l2', proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_p'))) like 'err:42501%');
select proof.rec('(1l) ... but the generator / scheduler (owner role, no login) still can',
  proof.attempt('after','1l3', null, format('update public.task set due_date = due_date + 1 where id = %L', proof.id('t_p')), true, 'postgres') = 'ok:1');
select proof.rec('(1l) ... and it can still close that task (status), the only other thing the generator does',
  proof.attempt('after','1l4', null, format('update public.task set status = ''cancelled'' where id = %L', proof.id('t_p')), true, 'postgres') = 'ok:1');

-- ═══ (2) she can submit ONE request with a new date and a typed reason of 20-500 characters ═══════════════════════════════
select proof.rec('(2a) reason of 19 characters refused (22023)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_c'), repeat('a', 19))) like 'err:22023%');
select proof.rec('(2a) 19 real characters padded with spaces to look longer: still refused (counted after trimming)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_c'), '   ' || repeat('a', 19) || '   ')) like 'err:22023%');
select proof.rec('(2a) reason of 501 characters refused (22023)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_c'), repeat('a', 501))) like 'err:22023%');
select proof.rec('(2a) empty / null reason refused',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, null)::text', proof.id('t_c'))) like 'err:22023%');
select proof.rec('(2b) exactly 20 characters accepted (t_c)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, (current_date + 30)::date, %L)::text', proof.id('t_c'), repeat('a', 20))) like 'ok:%"status": "pending"%');
select proof.rec('(2b) exactly 500 characters accepted (t_d)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, (current_date + 30)::date, %L)::text', proof.id('t_d'), repeat('b', 500))) like 'ok:%"status": "pending"%');
select proof.rec('(2c) a date that is not after the current due date is refused',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, %L::date, %L)::text', proof.id('t_b'), proof.task_val('t_b','due_date'), repeat('c', 40))) like 'err:22023%');
select proof.rec('(2c) a null date is refused',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, null, %L)::text', proof.id('t_b'), repeat('c', 40))) like 'err:22023%');
select proof.rec('(2c) a date in the past is refused (t_e is already 5 days late; yesterday is still the past)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, ((now() at time zone ''America/Los_Angeles'')::date - 1), %L)::text', proof.id('t_e'), repeat('c', 40))) like 'err:22023%');
select proof.rec('(2d) someone who is not an overseer cannot file (caregiver on her own task, executive on an overseer''s)',
  proof.call(proof.id('cg'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_h'), repeat('d', 40))) like 'err:42501%'
  and proof.call(proof.id('nina'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_a'), repeat('d', 40))) like 'err:42501%');
select proof.rec('(2d) an overseer cannot file on another overseer''s task',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_g'), repeat('d', 40))) like 'err:42501%');
select proof.rec('(2d) a closed / waiting-for-review task cannot be extended',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_f'), repeat('d', 40))) like 'err:22023%');
select proof.rec('(2d) nobody signed in can call it (anon refused at the privilege check)',
  proof.call(null, format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_a'), repeat('d', 40)), true, 'anon') like 'err:42501%');
select proof.rec('(2e) a task with no type counts as an ordinary task and can be extended',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, (current_date + 30)::date, %L)::text', proof.id('t_null'), repeat('e', 40))) like 'ok:%pending%');

select proof.rec('(2f) the valid request for t_a is accepted',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, ((now() at time zone ''America/Los_Angeles'')::date + 9), %L)::text', proof.id('t_a'), 'The cleared vendor cannot deliver the part until the following week.')) like 'ok:%"status": "pending"%');
select proof.rec('(2f) the request row holds the new date, the old date and the reason; the task is UNCHANGED until someone approves',
  (select requested_due_date = (now() at time zone 'America/Los_Angeles')::date + 9
      and previous_due_date = (now() at time zone 'America/Los_Angeles')::date + 3
      and status = 'pending' and requested_by = proof.id('ovs1') and reason like 'The cleared vendor%'
     from public.task_extension_request where task_id = proof.id('t_a'))
  and proof.task_val('t_a','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 3)::text
  and proof.task_val('t_a','original_due_date') is null);
select proof.rec('(2f) the database wrote the history line (not the browser): exactly one extension_requested event, by her, with the reason',
  proof.n_events('t_a','extension_requested') = 1
  and (select actor_id = proof.id('ovs1') and detail like '%The cleared vendor%' from public.task_event where task_id = proof.id('t_a') and event = 'extension_requested'));
select proof.rec('(2g) walkthrough_item / mar_check_item / recurring_task / past_due_timesheets tasks cannot be extended (fixed dates)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_w'), repeat('d', 40))) like 'err:42501%'
  and proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_m'), repeat('d', 40))) like 'err:42501%'
  and proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_r'), repeat('d', 40))) like 'err:42501%'
  and proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 30, %L)::text', proof.id('t_p'), repeat('d', 40))) like 'err:42501%');

-- ═══ (5) a second request on the same task is refused ═══════════════════════════════════════════════════════════════════
select proof.rec('(5a) a second request while the first is pending is refused (23505)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 40, %L)::text', proof.id('t_a'), repeat('f', 40))) like 'err:23505%');
select proof.rec('(5b) the database itself backs it: a second row for the same task violates the unique constraint',
  proof.attempt('after','5b', null, format('insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason) values (%L, %L, current_date + 50, current_date + 3, %L)', proof.id('t_a'), proof.id('ovs1'), repeat('g', 40)), true, 'postgres') like 'err:23505%');

-- ═══ (3) approvers resolve BY ROLE ═══════════════════════════════════════════════════════════════════════════════════════
select proof.rec('(3a) approvers for a task with no home = every active Team Lead (compliance_manager) + Home Director + the operations seat',
  (select array_agg(user_id order by user_id) from public.task_extension_approvers(proof.id('t_a')))
  = (select array_agg(id order by id) from proof.ids where label in ('tl1','tl3','hd1','nina')),
  (select string_agg(routed_by, ',' order by routed_by) from public.task_extension_approvers(proof.id('t_a'))));
select proof.rec('(3a) ... never the requester, an overseer, a caregiver, an excluded Team Lead, an inactive Team Lead, or a bare executive',
  not exists (select 1 from public.task_extension_approvers(proof.id('t_a')) a
               where a.user_id in (select id from proof.ids where label in ('ovs1','ovs2','cg','tl2','tl_off','exec2','troy'))));
select proof.rec('(3b) a Team Lead assigned to the task''s home wins over the others (pcp_chase_recipients tiers); Home Director and operations still included',
  (select array_agg(user_id order by user_id) from public.task_extension_approvers(proof.id('t_x')))
  = (select array_agg(id order by id) from proof.ids where label in ('tl3','hd1','nina')),
  (select string_agg(routed_by, ',' order by routed_by) from public.task_extension_approvers(proof.id('t_x'))));
update public.user_profile set is_active = false where id in (select id from proof.ids where label in ('tl1','tl3','hd1','nina'));
select proof.rec('(3c) nobody holds any approver role: falls back to the platform owner, never an unrouted request',
  (select array_agg(user_id) from public.task_extension_approvers(proof.id('t_a'))) = array[proof.id('troy')]
  and (select routed_by from public.task_extension_approvers(proof.id('t_a'))) = 'fallback_platform_owner');
update public.user_profile set is_active = true where id in (select id from proof.ids where label in ('tl1','tl3','hd1','nina'));

select proof.rec('(3d) may decide: Team Lead, Home Director, operations seat, and the executive tier',
  proof.call(proof.id('tl1'),   format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:true'
  and proof.call(proof.id('hd1'),   format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:true'
  and proof.call(proof.id('nina'),  format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:true'
  and proof.call(proof.id('exec2'), format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:true'
  and proof.call(proof.id('troy'),  format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:true');
select proof.rec('(3d) may NOT decide: caregiver, either overseer, an excluded Team Lead, an inactive Team Lead, anon',
  proof.call(proof.id('cg'),     format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:false'
  and proof.call(proof.id('ovs1'),   format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:false'
  and proof.call(proof.id('ovs2'),   format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:false'
  and proof.call(proof.id('tl2'),    format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:false'
  and proof.call(proof.id('tl_off'), format('select public.can_decide_task_extension(%L)::text', proof.id('t_a'))) = 'ok:false'
  and proof.call(null, format('select public.can_decide_task_extension(%L)::text', proof.id('t_a')), true, 'anon') like 'err:42501%');
select proof.rec('(3e) the approver''s inbox shows the request to a Team Lead and the Home Director, to nobody else',
  proof.call(proof.id('tl1'),  format('select count(*)::text from public.task_extension_inbox() where task_id = %L', proof.id('t_a'))) = 'ok:1'
  and proof.call(proof.id('hd1'),  format('select count(*)::text from public.task_extension_inbox() where task_id = %L', proof.id('t_a'))) = 'ok:1'
  and proof.call(proof.id('cg'),   format('select count(*)::text from public.task_extension_inbox() where task_id = %L', proof.id('t_a'))) = 'ok:0'
  and proof.call(proof.id('ovs1'), format('select count(*)::text from public.task_extension_inbox() where task_id = %L', proof.id('t_a'))) = 'ok:0'
  and proof.call(proof.id('ovs2'), format('select count(*)::text from public.task_extension_inbox() where task_id = %L', proof.id('t_a'))) = 'ok:0'
  and proof.call(proof.id('tl2'),  format('select count(*)::text from public.task_extension_inbox() where task_id = %L', proof.id('t_a'))) = 'ok:0');
select proof.rec('(3e) a Team Lead can see the request but NOT read the overseer''s task row (so the inbox is what shows her the title)',
  proof.call(proof.id('tl1'), format('select count(*)::text from public.task where id = %L', proof.id('t_a'))) = 'ok:0');
select proof.rec('(3f) row security on the request table: requester and approvers read it; another overseer and a caregiver read nothing',
  proof.call(proof.id('ovs1'), format('select count(*)::text from public.task_extension_request where task_id = %L', proof.id('t_a'))) = 'ok:1'
  and proof.call(proof.id('tl1'),  format('select count(*)::text from public.task_extension_request where task_id = %L', proof.id('t_a'))) = 'ok:1'
  and proof.call(proof.id('ovs2'), format('select count(*)::text from public.task_extension_request where task_id = %L', proof.id('t_a'))) = 'ok:0'
  and proof.call(proof.id('cg'),   format('select count(*)::text from public.task_extension_request where task_id = %L', proof.id('t_a'))) = 'ok:0');
select proof.rec('(3g) a caregiver, another overseer, and the requester herself cannot decide',
  proof.call(proof.id('cg'),   format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_a'))) like 'err:42501%'
  and proof.call(proof.id('ovs2'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_a'))) like 'err:42501%'
  and proof.call(proof.id('ovs1'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_a'))) like 'err:42501%');
select proof.rec('(3g) ... and after those refusals the request is still pending and the task still unchanged',
  (select status from public.task_extension_request where task_id = proof.id('t_a')) = 'pending'
  and proof.task_val('t_a','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 3)::text);

-- decline path on t_b
select proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, ((now() at time zone ''America/Los_Angeles'')::date + 8), %L)::text', proof.id('t_b'), 'Waiting on the county inspector; the visit was moved to next week.'));
select proof.rec('(3h) declining needs a reason (22023)',
  proof.call(proof.id('hd1'), format('select public.task_extension_decide(%L, ''declined'', null)::text', proof.req('t_b'))) like 'err:22023%'
  and proof.call(proof.id('hd1'), format('select public.task_extension_decide(%L, ''declined'', ''   '')::text', proof.req('t_b'))) like 'err:22023%');
select proof.rec('(3h) the Home Director declines with a reason: claimed, status declined, due date unchanged',
  proof.jlike(proof.call(proof.id('hd1'), format('select public.task_extension_decide(%L, ''declined'', ''Not this week; finish by Friday.'')::text', proof.req('t_b'))), '"claimed": true', '"status": "declined"')
  and proof.task_val('t_b','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 3)::text
  and proof.task_val('t_b','original_due_date') is null
  and proof.q(format('select (status = ''declined'' and resolved_by = %L and resolved_at is not null and resolution_note like ''Not this week%%'')::text from public.task_extension_request where task_id = %L', proof.id('hd1'), proof.id('t_b'))) = 'true');
select proof.rec('(3h) ... the database wrote the extension_declined event with the reason',
  proof.n_events('t_b','extension_declined') = 1
  and (select detail like '%Not this week%' from public.task_event where task_id = proof.id('t_b') and event = 'extension_declined'));
select proof.rec('(3h) ... a decision cannot be changed afterwards: an approve after the decline claims nothing',
  proof.jlike(proof.call(proof.id('tl1'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_b'))), '"claimed": false', '"status": "declined"')
  and proof.task_val('t_b','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 3)::text);
select proof.rec('(5c) after a DECLINE the overseer still cannot file a second request on that task (23505)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 40, %L)::text', proof.id('t_b'), repeat('h', 40))) like 'err:23505%');
select proof.rec('(3i) a bad decision word is refused',
  proof.call(proof.id('tl1'), format('select public.task_extension_decide(%L, ''maybe'', null)::text', proof.req('t_a'))) like 'err:22023%');

-- ═══ (4) approval applies the date, stamps the original, clears the reminder state, and the DATABASE writes the event ═════════
select proof.rec('(4) before approving, t_a carries reminder state and no original date',
  proof.task_val('t_a','reminder_stage') = 'due_soon' and proof.task_val('t_a','last_reminder_at') is not null and proof.task_val('t_a','original_due_date') is null);
select proof.rec('(4) a Team Lead approves: claimed, status approved',
  proof.jlike(proof.call(proof.id('tl1'), format('select public.task_extension_decide(%L, ''approved'', ''Fine, the part is on order.'')::text', proof.req('t_a'))), '"claimed": true', '"status": "approved"'));
select proof.rec('(4) the task has the NEW due date',
  proof.task_val('t_a','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 9)::text);
select proof.rec('(4) original_due_date was stamped with the OLD date',
  proof.task_val('t_a','original_due_date') = ((now() at time zone 'America/Los_Angeles')::date + 3)::text);
select proof.rec('(4) reminder_stage and last_reminder_at are cleared',
  proof.task_val('t_a','reminder_stage') is null and proof.task_val('t_a','last_reminder_at') is null);
select proof.rec('(4) the request is closed out: approved, who and when recorded',
  (select status = 'approved' and resolved_by = proof.id('tl1') and resolved_at is not null and resolution_note like 'Fine%' from public.task_extension_request where task_id = proof.id('t_a')));
select proof.rec('(4) the database wrote exactly one extension_approved event (this script never inserts a task_event row itself)',
  proof.n_events('t_a','extension_approved') = 1
  and (select actor_id = proof.id('tl1') and detail like 'Due date moved from%to%' from public.task_event where task_id = proof.id('t_a') and event = 'extension_approved'));
select proof.rec('(4) first decision wins: a second approver and a late decline both claim nothing, no second event, date unchanged',
  proof.call(proof.id('hd1'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_a'))) like 'ok:%"claimed": false%'
  and proof.call(proof.id('hd1'), format('select public.task_extension_decide(%L, ''declined'', ''too late'')::text', proof.req('t_a'))) like 'ok:%"claimed": false%'
  and proof.n_events('t_a','extension_approved') = 1 and proof.n_events('t_a','extension_declined') = 0
  and proof.task_val('t_a','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 9)::text);
select proof.rec('(4) the lock is still on afterwards: she cannot move the new date or rewrite the original',
  proof.attempt('after','4x1', proof.id('ovs1'), format('update public.task set due_date = due_date + 3 where id = %L', proof.id('t_a'))) like 'err:42501%'
  and proof.attempt('after','4x2', proof.id('ovs1'), format('update public.task set original_due_date = null where id = %L', proof.id('t_a'))) like 'err:42501%');
select proof.rec('(5d) after an APPROVAL she cannot file a second request either (23505)',
  proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, current_date + 60, %L)::text', proof.id('t_a'), repeat('i', 40))) like 'err:23505%');
select proof.rec('(4) the flag is not left on: after the approval a plain overseer update still hits the guard in the SAME transaction',
  current_setting('app.task_extension_rpc', true) is distinct from 'on');

-- the owner is attributed to the Executive Director seat (effective_actor_uuid), the real login still decides who MAY
select proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, ((now() at time zone ''America/Los_Angeles'')::date + 12), %L)::text', proof.id('t_c'), 'dup'));  -- t_c already has one: refused, ignored
select proof.rec('(4) the platform owner approving is recorded as the Executive Director seat; his real login still counts as the approver',
  proof.call(proof.id('troy'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_c'))) like 'ok:%"claimed": true%'
  and proof.q(format('select (resolved_by = %L)::text from public.task_extension_request where task_id = %L', proof.id('nina'), proof.id('t_c'))) = 'true'
  and proof.q(format('select (actor_id = %L)::text from public.task_event where task_id = %L and event = ''extension_approved''', proof.id('nina'), proof.id('t_c'))) = 'true');

-- days_late reads the original date
select proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, ((now() at time zone ''America/Los_Angeles'')::date + 2), %L)::text', proof.id('t_e'), 'Five days behind already; the supplier delay is outside my control.'));
select proof.call(proof.id('nina'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_e')));
select proof.rec('(4m) v_task_metrics.days_late counts from the ORIGINAL due date (5), while is_overdue follows the new date (false)',
  (select days_late = 5 and is_overdue = false and due_date = (now() at time zone 'America/Los_Angeles')::date + 2 from public.v_task_metrics where task_id = proof.id('t_e')));
select proof.rec('(4m) a task that never moved still measures from due_date (no original): same as before',
  (select days_late = 0 from public.v_task_metrics where task_id = proof.id('t_h'))
  and (select original_due_date is null from public.task where id = proof.id('t_h')));
update public.task set status = 'approved', closed_at = now() where id = proof.id('t_e');
select proof.rec('(4m) closed: still measured from the original date',
  (select days_late = 5 from public.v_task_metrics where task_id = proof.id('t_e')));
select proof.rec('(4m) the view is otherwise identical: same column list and order as before, security_invoker kept',
  (select to_jsonb(array_agg(column_name::text order by ordinal_position)) from information_schema.columns where table_schema = 'public' and table_name = 'v_task_metrics')
   = (select val from proof.snapshot where label = 'view_cols')
  and (select coalesce(reloptions::text, '') like '%security_invoker=true%' from pg_class where oid = 'public.v_task_metrics'::regclass));
select proof.rec('(4m) the view gives the very same row as before for every untouched task (' || (select count(*) from proof.snapshot where label like 'metrics:%') || ' tasks compared)',
  not exists (select 1 from proof.snapshot s where s.label like 'metrics:%'
               and s.val is distinct from (select to_jsonb(v) from public.v_task_metrics v where v.task_id = proof.id(substr(s.label, 9)))));

-- approval refusals leave the request pending
select proof.call(proof.id('ovs1'), format('select public.task_extension_submit(%L, ((now() at time zone ''America/Los_Angeles'')::date + 20), %L)::text', proof.id('t_d'), 'ignored: t_d already has one'));
update public.task set status = 'approved', closed_at = now() where id = proof.id('t_d');
select proof.rec('(4n) approving a task that has closed meanwhile is refused (22023), the request stays pending, decline still possible',
  proof.call(proof.id('tl1'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_d'))) like 'err:22023%'
  and (select status from public.task_extension_request where task_id = proof.id('t_d')) = 'pending'
  and proof.call(proof.id('tl1'), format('select public.task_extension_decide(%L, ''declined'', ''Task already done.'')::text', proof.req('t_d'))) like 'ok:%"claimed": true%');

-- ═══ (6) walkthrough_item and mar_check_item due dates stay locked EXACTLY as today ═══════════════════════════════════════════
select proof.rec('(6a) executive vs walkthrough due date: same answer as before the migration (refused, by the walkthrough guard)',
  proof.attempt('after','nina edits walkthrough due date', proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_w')), false)
    = proof.baseline('nina edits walkthrough due date')
  and proof.baseline('nina edits walkthrough due date') like 'err:42501:The owner, due date and details of a walkthrough task cannot be changed here.%');
select proof.rec('(6a) overseer vs walkthrough due date: same answer as before',
  proof.attempt('after','ovs1 edits walkthrough due date', proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_w')), false)
    = proof.baseline('ovs1 edits walkthrough due date')
  and proof.baseline('ovs1 edits walkthrough due date') like 'err:42501%');
select proof.rec('(6b) executive vs mar_check_item due date: same answer as before (refused, by the MAR guard)',
  proof.attempt('after','nina edits mar due date', proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_m')), false)
    = proof.baseline('nina edits mar due date')
  and proof.baseline('nina edits mar due date') like 'err:42501:The owner, due date and details of a MAR check task cannot be changed here.%');
select proof.rec('(6b) overseer vs mar_check_item due date: same answer as before',
  proof.attempt('after','ovs1 edits mar due date', proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_m')), false)
    = proof.baseline('ovs1 edits mar due date')
  and proof.baseline('ovs1 edits mar due date') like 'err:42501%');
select proof.rec('(6c) the owner / scheduler path is unchanged for both (still allowed, as the walkthrough and MAR functions rely on)',
  proof.attempt('after','owner walk', null, format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_w')), false, 'postgres') = proof.baseline('owner (scheduler) edits walkthrough due date')
  and proof.attempt('after','owner mar', null, format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_m')), false, 'postgres') = proof.baseline('owner (scheduler) edits mar due date')
  and proof.baseline('owner (scheduler) edits walkthrough due date') = 'ok:1');
select proof.rec('(6d) recurring_task due date: same answers as before (executive allowed, overseer refused)',
  proof.attempt('after','nina edits recurring due date', proof.id('nina'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_r')), false) = proof.baseline('nina edits recurring due date')
  and proof.attempt('after','ovs1 edits recurring due date', proof.id('ovs1'), format('update public.task set due_date = due_date + 5 where id = %L', proof.id('t_r')), false) = proof.baseline('ovs1 edits recurring due date')
  and proof.baseline('ovs1 edits recurring due date') like 'err:42501%');
-- Forged rows: someone with table-owner rights inserts a request for a walkthrough / MAR / past-due task. The decide function must still refuse.
insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason)
  select proof.id(l), proof.id('ovs1'), (now() at time zone 'America/Los_Angeles')::date + 20, (now() at time zone 'America/Los_Angeles')::date + 1, repeat('z', 40)
    from unnest(array['t_w','t_m','t_r']) l;
select proof.rec('(6e) even a forged request row cannot move a walkthrough, MAR or recurring due date: approval refused (42501), due date and request untouched',
  proof.call(proof.id('nina'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_w'))) like 'err:42501%'
  and proof.call(proof.id('nina'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_m'))) like 'err:42501%'
  and proof.call(proof.id('nina'), format('select public.task_extension_decide(%L, ''approved'', null)::text', proof.req('t_r'))) like 'err:42501%'
  and proof.task_val('t_w','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 1)::text
  and proof.task_val('t_m','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 1)::text
  and proof.task_val('t_r','due_date') = ((now() at time zone 'America/Los_Angeles')::date + 1)::text
  and (select count(*) from public.task_extension_request where task_id in (proof.id('t_w'), proof.id('t_m'), proof.id('t_r')) and status = 'pending') = 3);

-- ═══ task_event is append-only for signed-in users ════════════════════════════════════════════════════════════════════════════
select proof.rec('(7) BASELINE: before the migration a login that could see the task could rewrite and erase its history',
  proof.baseline('ovs1 updates a task_event row') = 'ok:1' and proof.baseline('ovs1 deletes a task_event row') = 'ok:1');
select proof.rec('(7a) UPDATE of a task_event row refused (42501) for an overseer, an executive and anon',
  proof.attempt('after','7a1', proof.id('ovs1'), format('update public.task_event set detail = ''x'' where task_id = %L', proof.id('t_a'))) like 'err:42501%'
  and proof.attempt('after','7a2', proof.id('nina'), format('update public.task_event set detail = ''x'' where task_id = %L', proof.id('t_a'))) like 'err:42501%'
  and proof.attempt('after','7a3', null, 'update public.task_event set detail = ''x''', true, 'anon') like 'err:42501%');
select proof.rec('(7b) DELETE of a task_event row refused (42501)',
  proof.attempt('after','7b1', proof.id('nina'), format('delete from public.task_event where task_id = %L', proof.id('t_a'))) like 'err:42501%'
  and proof.attempt('after','7b2', proof.id('ovs1'), format('delete from public.task_event where task_id = %L', proof.id('t_a'))) like 'err:42501%');
select proof.rec('(7c) reading and appending history still works for a signed-in login',
  proof.attempt('after','7c1', proof.id('ovs1'), format('insert into public.task_event (task_id, event, actor_id, detail) values (%L, ''comment'', %L, ''still works'')', proof.id('t_a'), proof.id('ovs1'))) = 'ok:1'
  and proof.call(proof.id('ovs1'), format('select count(*)::text from public.task_event where task_id = %L', proof.id('t_a'))) not like 'ok:0');
-- Put the privilege AND a permissive policy back (inside this rolled-back transaction) to show the trigger alone still holds.
grant update, delete on public.task_event to authenticated;
create policy tmp_upd on public.task_event for update to authenticated using (true) with check (true);
create policy tmp_del on public.task_event for delete to authenticated using (true);
select proof.rec('(7d) backstop: even with the privilege AND a permissive policy put back, the trigger refuses UPDATE and DELETE (42501)',
  proof.attempt('after','7d1', proof.id('nina'), format('update public.task_event set detail = ''x'' where task_id = %L', proof.id('t_a'))) like 'err:42501:The task history cannot be edited or deleted.%'
  and proof.attempt('after','7d2', proof.id('nina'), format('delete from public.task_event where task_id = %L', proof.id('t_a'))) like 'err:42501:The task history cannot be edited or deleted.%');
drop policy tmp_upd on public.task_event;
drop policy tmp_del on public.task_event;
revoke update, delete on public.task_event from authenticated;
select proof.rec('(7e) the owner / scheduler role is unchanged (can still correct a row)',
  proof.attempt('after','7e', null, format('update public.task_event set detail = detail where task_id = %L', proof.id('t_a')), false, 'postgres') like 'ok:%');
select proof.rec('(7f) deleting a TASK still cascades its history away without error (the cascade runs as the table owner)',
  proof.n_events('t_del','created') = 1
  and proof.attempt('after','7f', proof.id('nina'), format('delete from public.task where id = %L', proof.id('t_del'))) = 'ok:1'
  and proof.q(format('select count(*)::text from public.task_event where task_id = %L', proof.id('t_del'))) = '0');

-- ═══ the new table and functions are locked when they are born ═════════════════════════════════════════════════════════════════
select proof.rec('(8a) request table: row security on; one policy per command (select / insert / update / delete)',
  (select relrowsecurity from pg_class where oid = 'public.task_extension_request'::regclass)
  and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'task_extension_request') = 4
  and (select count(distinct cmd) from pg_policies where schemaname = 'public' and tablename = 'task_extension_request') = 4);
select proof.rec('(8b) request table: no privilege for anon or public; authenticated has SELECT only (no INSERT / UPDATE / DELETE / TRUNCATE / REFERENCES / TRIGGER)',
  not has_table_privilege('anon', 'public.task_extension_request', 'select')
  and not has_table_privilege('anon', 'public.task_extension_request', 'insert')
  and has_table_privilege('authenticated', 'public.task_extension_request', 'select')
  and not has_table_privilege('authenticated', 'public.task_extension_request', 'insert')
  and not has_table_privilege('authenticated', 'public.task_extension_request', 'update')
  and not has_table_privilege('authenticated', 'public.task_extension_request', 'delete')
  and not has_table_privilege('authenticated', 'public.task_extension_request', 'truncate')
  and not has_table_privilege('authenticated', 'public.task_extension_request', 'references')
  and not has_table_privilege('authenticated', 'public.task_extension_request', 'trigger'));
select proof.rec('(8c) no policy on the request table is "true for everyone" (nothing says any signed-in login can do anything)',
  not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'task_extension_request'
               and (coalesce(qual, '') = 'true' or coalesce(with_check, '') = 'true' or policyname like '%authenticated_all%')));
select proof.rec('(8d) every new function: anon and PUBLIC cannot execute; the internal resolver is not callable by a signed-in login either',
  not has_function_privilege('anon', 'public.task_extension_submit(uuid,date,text)', 'execute')
  and not has_function_privilege('anon', 'public.task_extension_decide(uuid,text,text)', 'execute')
  and not has_function_privilege('anon', 'public.task_extension_inbox()', 'execute')
  and not has_function_privilege('anon', 'public.can_decide_task_extension(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.task_assignee_is_overseer(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.task_extension_approvers(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.task_extension_approvers(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.task_extension_submit(uuid,date,text)', 'execute')
  and has_function_privilege('authenticated', 'public.task_extension_decide(uuid,text,text)', 'execute')
  and has_function_privilege('authenticated', 'public.task_extension_inbox()', 'execute')
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_extension_submit','task_extension_decide','task_extension_inbox','can_decide_task_extension','task_assignee_is_overseer','task_extension_approvers')
        and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)) = 0);
select proof.rec('(8e) the three client functions and the inbox are SECURITY DEFINER with a pinned search_path',
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
        and p.proname in ('task_extension_submit','task_extension_decide','task_extension_inbox','can_decide_task_extension','task_extension_approvers','task_assignee_is_overseer')
        and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) = 6);

-- ═══ the real guards the migration must not have disturbed are byte-for-byte the live ones ════════════════════════════════════
select proof.rec('(9) the guards and helpers this proof relies on are the committed ones AND match live (md5 of the body, read from production 2026-12-07)',
  (select string_agg(proname || '=' || md5(prosrc), ',' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('can_manage_recurring_tasks','can_see_task','effective_actor_uuid','is_exec_or_home_director','overseer_lock_applies','task_mar_check_item_guard','task_reassignment_request_touch','task_recurring_task_guard','task_walkthrough_item_guard','weekly_insurance_platform_owner'))
  = 'can_manage_recurring_tasks=c7d91b491bae962c4e2a60efed7c851a,can_see_task=2522670bed3d1585ee926190eecb779e,effective_actor_uuid=6679dbc85a8d7a17ffb1c2a7f8347fd8,is_exec_or_home_director=26da404a4ee69cbfa07ccaf381dfa503,overseer_lock_applies=d764919860e7ee3425d25aea5879b32d,task_mar_check_item_guard=ce5f1c65c5df0704a92876359b9d5272,task_reassignment_request_touch=1c4318bee4240d4113d86fad7eb15623,task_recurring_task_guard=aad1ec06a271c5af34cff703a98f18b8,task_walkthrough_item_guard=4d415fffeabd541dfb8d46e49213fdc6,weekly_insurance_platform_owner=83bf2e514d291c95d26b51c90a7fcddd',
  (select string_agg(proname || '=' || md5(prosrc), ',' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('can_manage_recurring_tasks','can_see_task','effective_actor_uuid','is_exec_or_home_director','overseer_lock_applies','task_mar_check_item_guard','task_reassignment_request_touch','task_recurring_task_guard','task_walkthrough_item_guard','weekly_insurance_platform_owner')));
select proof.rec('(10) original_due_date is a nullable date on task',
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'task' and column_name = 'original_due_date' and data_type = 'date' and is_nullable = 'YES'));

\o
select status || ' ' || name || coalesce('   [' || detail || ']', '') from proof.results order by seq;
select 'SUMMARY: ' || count(*) filter (where status = 'PASS') || ' pass, ' || count(*) filter (where status = 'FAIL') || ' fail' from proof.results;
rollback;
