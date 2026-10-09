-- Behaviour proofs for 20261009033408_cash_envelope_pickup_cancel_sibling.
-- Runs after 02_behaviour.sql on the same cluster, with the NEW migration
-- applied on top of the old trigger. Fresh keys k5..k12 so nothing from 02
-- interferes. Every check RAISEs on failure (ON_ERROR_STOP).
\set mark    '''aaaaaaaa-0000-0000-0000-00000000000a'''
\set javier  '''aaaaaaaa-0000-0000-0000-00000000000b'''
\set desiree '''aaaaaaaa-0000-0000-0000-00000000000c'''
\set alyssa  '''aaaaaaaa-0000-0000-0000-00000000000d'''

create temp table money_before_c as
  select md5(string_agg(t::text, '|' order by t::text)) h from (
    select p::text t from public.accounting_payment p union all select i::text from public.accounting_invoice i) s;

-- Helper: raise a pickup pair (+ one open alert each) for a key, posted by Desiree.
create or replace function pg_temp.raise_pair(p_key uuid) returns void language sql as $$
  insert into public.task (title, acceptance_criteria, task_type, source_entity_type, source_entity_id,
                           assigned_to, assigned_by, reviewer_id, source, status, due_date)
  select 'Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'accounting_payment', p_key,
         a, 'aaaaaaaa-0000-0000-0000-00000000000c', a, 'auto', 'pending', current_date + 1
    from unnest(array['aaaaaaaa-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000b']::uuid[]) a;
  insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, title, context_key, source_entity_type, source_entity_id)
  select 'task_assigned', 'task', 'info', t.assigned_to::text, 'New task', 'task_assigned_' || t.id, 'task', t.id::text
    from public.task t where t.source_entity_id = p_key and t.task_type = 'cash_envelope_pickup';
$$;
create or replace function pg_temp.status_of(p_key uuid, p_who uuid) returns text language sql as $$
  select status from public.task where task_type = 'cash_envelope_pickup' and source_entity_id = p_key and assigned_to = p_who
$$;
create or replace function pg_temp.note_of(p_key uuid, p_who uuid) returns text language sql as $$
  select review_note from public.task where task_type = 'cash_envelope_pickup' and source_entity_id = p_key and assigned_to = p_who
$$;
create or replace function pg_temp.events_on(p_key uuid) returns bigint language sql as $$
  select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.source_entity_id = p_key
$$;
create or replace function pg_temp.resolved_alerts(p_key uuid) returns text language sql as $$
  select coalesce(string_agg(t.assigned_to::text, ',' order by t.assigned_to), '')
    from public.system_alert a join public.task t on a.source_entity_id = t.id::text
   where t.source_entity_id = p_key and a.resolved_at is not null
$$;

\echo '== trigger definition after the new migration =='
select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_task_close_cash_envelope_siblings';

-- ── (a) Mark cancels his copy (as Mark, through RLS) → Javier's cancelled ──
\echo '== (a) cancel Mark''s =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-00000000000a');
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a"}', false);
update public.task set status = 'cancelled', closed_at = now(), last_activity_at = now()
 where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000a' and assigned_to = :mark;
reset role;
select set_config('request.jwt.claims', '{}', false) as claims_cleared;
select (select first_name from public.user_profile where id = t.assigned_to) who, t.status, t.review_note, t.closed_at is not null closed
  from public.task t where t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000a' order by who;
select e.event, e.from_status, e.to_status, e.detail from public.task_event e join public.task t on t.id = e.task_id
 where t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000a';
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000b') <> 'cancelled' then raise exception '(a) FAILED: Javier not cancelled'; end if;
  if pg_temp.note_of('eeeeeeee-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000b') is distinct from 'Closed automatically - cancelled by Mark Labella' then
    raise exception '(a) FAILED: note = %', pg_temp.note_of('eeeeeeee-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000b'); end if;
  if pg_temp.events_on('eeeeeeee-0000-0000-0000-00000000000a') <> 1 then raise exception '(a) FAILED: % events', pg_temp.events_on('eeeeeeee-0000-0000-0000-00000000000a'); end if;
  if pg_temp.resolved_alerts('eeeeeeee-0000-0000-0000-00000000000a') <> 'aaaaaaaa-0000-0000-0000-00000000000b' then raise exception '(a) FAILED: resolved alerts = %', pg_temp.resolved_alerts('eeeeeeee-0000-0000-0000-00000000000a'); end if;
  raise notice '(a) OK: Javier cancelled, note "Closed automatically - cancelled by Mark Labella", 1 event, only Javier''s alert resolved';
end $$;

-- ── (b) Javier cancels his copy → Mark's cancelled ──────────────────────────
\echo '== (b) cancel Javier''s =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-00000000000b');
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000b"}', false);
update public.task set status = 'cancelled', closed_at = now()
 where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000b' and assigned_to = :javier;
reset role;
select set_config('request.jwt.claims', '{}', false) as claims_cleared;
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-00000000000a') <> 'cancelled' then raise exception '(b) FAILED'; end if;
  if pg_temp.note_of('eeeeeeee-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-00000000000a') is distinct from 'Closed automatically - cancelled by Javier Castro' then raise exception '(b) FAILED: note'; end if;
  if pg_temp.events_on('eeeeeeee-0000-0000-0000-00000000000b') <> 1 then raise exception '(b) FAILED: events'; end if;
  if pg_temp.resolved_alerts('eeeeeeee-0000-0000-0000-00000000000b') <> 'aaaaaaaa-0000-0000-0000-00000000000a' then raise exception '(b) FAILED: alerts'; end if;
  raise notice '(b) OK: Mark cancelled, note "Closed automatically - cancelled by Javier Castro", 1 event, only Mark''s alert resolved';
end $$;

-- ── (c) Mark approved, then Javier's cancelled → Mark stays approved ───────
-- Approving Mark already auto-approves Javier (old behaviour), so Javier is
-- moved back to pending by hand first (as a person re-opening it would).
\echo '== (c) approved Mark, then cancel Javier =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-00000000000c');
update public.task set status = 'approved' where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000c' and assigned_to = :mark;
update public.task set status = 'pending', review_note = null where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000c' and assigned_to = :javier;
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000c' and assigned_to = :javier;
select (select first_name from public.user_profile where id = t.assigned_to) who, t.status, t.review_note
  from public.task t where t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000c' order by who;
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-00000000000a') <> 'approved' then raise exception '(c) FAILED: Mark''s approved copy was overwritten'; end if;
  raise notice '(c) OK: Mark stays approved after Javier''s cancel';
end $$;
-- (c2) the same with Javier's copy cancelled straight from approved
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-0000000000c2');
update public.task set status = 'approved' where source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000c2' and assigned_to = :mark;
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000c2' and assigned_to = :javier;
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-0000000000c2', 'aaaaaaaa-0000-0000-0000-00000000000a') <> 'approved' then raise exception '(c2) FAILED'; end if;
  raise notice '(c2) OK: approved → cancelled on Javier''s copy leaves Mark approved';
end $$;

-- ── (d) Mark cancelled (Javier auto-cancelled), then Javier approved by hand ─
\echo '== (d) cancel Mark, then approve Javier by hand =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-00000000000d');
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000d' and assigned_to = :mark;
update public.task set status = 'approved' where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000d' and assigned_to = :javier;
select (select first_name from public.user_profile where id = t.assigned_to) who, t.status, t.review_note
  from public.task t where t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000d' order by who;
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-00000000000d', 'aaaaaaaa-0000-0000-0000-00000000000a') <> 'cancelled' then raise exception '(d) FAILED: Mark changed'; end if;
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-00000000000d', 'aaaaaaaa-0000-0000-0000-00000000000b') <> 'approved' then raise exception '(d) FAILED: Javier not approved'; end if;
  if pg_temp.events_on('eeeeeeee-0000-0000-0000-00000000000d') <> 1 then raise exception '(d) FAILED: % events (expected only the auto-cancel)', pg_temp.events_on('eeeeeeee-0000-0000-0000-00000000000d'); end if;
  raise notice '(d) OK: hand-approving Javier changed nothing on Mark, no error, no extra event, no loop';
end $$;

-- ── (e) Approve still closes the sibling exactly as before ─────────────────
\echo '== (e) approve =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-00000000000e');
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a"}', false);
update public.task set status = 'approved', reviewed_at = now(), closed_at = now()
 where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000e' and assigned_to = :mark;
reset role;
select set_config('request.jwt.claims', '{}', false) as claims_cleared;
select e.event, e.from_status, e.to_status, e.detail from public.task_event e join public.task t on t.id = e.task_id
 where t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000e';
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-00000000000e', 'aaaaaaaa-0000-0000-0000-00000000000b') <> 'approved' then raise exception '(e) FAILED'; end if;
  if pg_temp.note_of('eeeeeeee-0000-0000-0000-00000000000e', 'aaaaaaaa-0000-0000-0000-00000000000b') is distinct from 'Closed automatically - picked up by Mark Labella' then raise exception '(e) FAILED: note'; end if;
  if pg_temp.events_on('eeeeeeee-0000-0000-0000-00000000000e') <> 1 then raise exception '(e) FAILED: events'; end if;
  if (select event from public.task_event e join public.task t on t.id = e.task_id where t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000e') <> 'approved' then raise exception '(e) FAILED: event type'; end if;
  if pg_temp.resolved_alerts('eeeeeeee-0000-0000-0000-00000000000e') <> 'aaaaaaaa-0000-0000-0000-00000000000b' then raise exception '(e) FAILED: alerts'; end if;
  if (select completed_flag from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000e' and assigned_to = 'aaaaaaaa-0000-0000-0000-00000000000b') is not true then raise exception '(e) FAILED: completed_flag'; end if;
  raise notice '(e) OK: approve → sibling approved, "picked up by Mark Labella", 1 approved event, only Javier''s alert resolved';
end $$;

-- ── (f) Other task type with the same source_entity_id untouched by a cancel ─
\echo '== (f) other task type, same key =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-00000000000f');
insert into public.task (title, acceptance_criteria, task_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
values ('Unrelated, same entity id', 'x', 'task', 'eeeeeeee-0000-0000-0000-00000000000f', :alyssa, :desiree, :alyssa, 'manual', current_date + 3);
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000f' and task_type = 'cash_envelope_pickup' and assigned_to = :mark;
do $$ begin
  if (select status from public.task where task_type = 'task' and source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000f') <> 'pending' then raise exception '(f) FAILED'; end if;
  if (select review_note from public.task where task_type = 'task' and source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000f') is not null then raise exception '(f) FAILED: note'; end if;
  raise notice '(f) OK: other-type task with the same source_entity_id still pending, no note';
end $$;
-- …and cancelling that other-type task fires nothing.
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000f' and task_type = 'task';
do $$ begin
  if (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.task_type = 'task' and t.source_entity_id = 'eeeeeeee-0000-0000-0000-00000000000f') <> 0 then raise exception '(f2) FAILED'; end if;
  raise notice '(f2) OK: cancelling a non-pickup task wrote no events';
end $$;

-- ── (g) Another payment's pickup tasks untouched ───────────────────────────
\echo '== (g) other payment =='
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-000000000099');
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-000000000098');
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000099' and assigned_to = :mark;
do $$ begin
  if (select count(*) from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000098' and status = 'pending') <> 2 then raise exception '(g) FAILED'; end if;
  if pg_temp.events_on('eeeeeeee-0000-0000-0000-000000000098') <> 0 or pg_temp.resolved_alerts('eeeeeeee-0000-0000-0000-000000000098') <> '' then raise exception '(g) FAILED: events/alerts'; end if;
  raise notice '(g) OK: the other payment''s 2 tasks still pending, no events, no alerts resolved';
end $$;

-- ── (h) Canceller who cannot see the sibling under RLS ──────────────────────
\echo '== (h) canceller without visibility of the sibling =='
update public.user_profile set role = 'user' where id = :mark;
update public.functional_assignment set assigned_role = 'accounting_manager' where user_email = 'mark@example.com';
select pg_temp.raise_pair('eeeeeeee-0000-0000-0000-0000000000a8');
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a"}', false);
select count(*) as tasks_mark_can_see from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000a8';
update public.task set status = 'cancelled' where source_entity_id = 'eeeeeeee-0000-0000-0000-0000000000a8' and assigned_to = :mark;
reset role;
select set_config('request.jwt.claims', '{}', false) as claims_cleared;
do $$ begin
  if pg_temp.status_of('eeeeeeee-0000-0000-0000-0000000000a8', 'aaaaaaaa-0000-0000-0000-00000000000b') <> 'cancelled' then raise exception '(h) FAILED'; end if;
  raise notice '(h) OK: sibling cancelled although the canceller could not see it';
end $$;
update public.user_profile set role = 'admin' where id = :mark;
update public.functional_assignment set assigned_role = 'executive_director' where user_email = 'mark@example.com';

-- ── Money untouched ──────────────────────────────────────────────────────────
do $$ begin
  if (select h from money_before_c) is distinct from (
      select md5(string_agg(t::text, '|' order by t::text)) from (
        select p::text t from public.accounting_payment p union all select i::text from public.accounting_invoice i) s) then
    raise exception 'money FAILED';
  end if;
  raise notice 'money OK: every payment and invoice row byte-identical before vs after';
end $$;
