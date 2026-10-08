-- Behaviour proofs for 20261008143144_cash_envelope_pickup_tasks.
-- Every check RAISEs on failure (psql runs with ON_ERROR_STOP), and the rows
-- each step writes are printed.
\set mark    '''aaaaaaaa-0000-0000-0000-00000000000a'''
\set javier  '''aaaaaaaa-0000-0000-0000-00000000000b'''
\set desiree '''aaaaaaaa-0000-0000-0000-00000000000c'''
\set alyssa  '''aaaaaaaa-0000-0000-0000-00000000000d'''
\set k1      '''eeeeeeee-0000-0000-0000-000000000001'''
\set k2      '''eeeeeeee-0000-0000-0000-000000000002'''
\set k3      '''eeeeeeee-0000-0000-0000-000000000003'''
\set k4      '''eeeeeeee-0000-0000-0000-000000000004'''

create temp table money_before as
  select md5(string_agg(t::text, '|' order by t::text)) h from (
    select p::text t from public.accounting_payment p union all select i::text from public.accounting_invoice i) s;
grant select on money_before to authenticated;

-- ── #7 A non-exec poster (accounting_manager) creates BOTH tasks in ONE insert,
--     through RLS, and reads them back (RETURNING needs the SELECT policy). ────
\echo '== #7 accounting_manager inserts both pickup tasks through RLS =='
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000c"}', false);
select public.is_exec_or_home_director() as poster_is_exec;
insert into public.task (title, description, acceptance_criteria, task_type, source_entity_type, source_entity_id,
                         assigned_to, assigned_by, reviewer_id, priority, source, status, due_date)
select 'Pick up cash from envelope', 'desc', 'Pick up the envelope.', 'cash_envelope_pickup', 'check_group', :k1,
       a, :desiree, a, 'normal', 'auto', 'pending', current_date + 1
  from unnest(array[:mark, :javier]::uuid[]) a
returning id, assigned_to, assigned_by, status;
reset role;

do $$ begin
  if (select count(*) from public.task where task_type = 'cash_envelope_pickup' and source_entity_id = 'eeeeeeee-0000-0000-0000-000000000001') <> 2 then
    raise exception '#7 FAILED: expected 2 tasks for k1';
  end if;
  raise notice '#7 OK: non-exec poster created 2 tasks through RLS, no error';
end $$;

-- Alerts for the two copies (what createTaskAlert writes), so the sibling
-- resolve can be observed.
insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, title, context_key, source_entity_type, source_entity_id)
select 'task_assigned', 'task', 'info', t.assigned_to::text, 'New task: Pick up cash from envelope', 'task_assigned_' || t.id, 'task', t.id::text
  from public.task t where t.source_entity_id = :k1;

-- ── #5 Both or neither: one bad row fails the whole statement ──────────────
\echo '== #5 both-or-neither =='
do $$ begin
  begin
    insert into public.task (title, acceptance_criteria, task_type, source_entity_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
    values ('Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'check_group', 'eeeeeeee-0000-0000-0000-000000000002',
            'aaaaaaaa-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-00000000000a', 'auto', current_date),
           ('Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'check_group', 'eeeeeeee-0000-0000-0000-000000000002',
            'ffffffff-ffff-ffff-ffff-ffffffffffff', 'aaaaaaaa-0000-0000-0000-00000000000c', 'aaaaaaaa-0000-0000-0000-00000000000a', 'auto', current_date);
    raise exception '#5 FAILED: bad second row was accepted';
  exception when foreign_key_violation then null;
  end;
  if exists (select 1 from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000002') then
    raise exception '#5 FAILED: a task exists for k2 after the failed insert';
  end if;
  raise notice '#5 OK: second insert failed (FK) -> 0 tasks for either person';
end $$;

-- ── Unique key: a retry / double-click cannot add a copy ────────────────────
\echo '== unique (source_entity_id, assigned_to) =='
do $$ begin
  begin
    insert into public.task (title, acceptance_criteria, task_type, source_entity_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
    select 'Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'check_group', 'eeeeeeee-0000-0000-0000-000000000001', a,
           'aaaaaaaa-0000-0000-0000-00000000000c', a, 'auto', current_date
      from unnest(array['aaaaaaaa-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-00000000000b']::uuid[]) a;
    raise exception 'unique FAILED: duplicate set accepted';
  exception when unique_violation then null;
  end;
  if (select count(*) from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000001') <> 2 then
    raise exception 'unique FAILED: count changed';
  end if;
  raise notice 'unique OK: retry refused with 23505, still 2 tasks';
end $$;

-- A different task type may share the key (the index is partial).
insert into public.task (title, acceptance_criteria, task_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
values ('Unrelated task, same entity id', 'x', 'task', :k1, :alyssa, :desiree, :alyssa, 'manual', current_date + 3);

-- ── (l) Closing a NON-pickup task is unaffected by the trigger ──────────────
\echo '== (l) closing a non-pickup task =='
update public.task set status = 'approved', closed_at = now()
 where task_type = 'task' and source_entity_id = :k1;
do $$ begin
  if (select count(*) from public.task where task_type = 'cash_envelope_pickup' and source_entity_id = 'eeeeeeee-0000-0000-0000-000000000001' and status = 'pending') <> 2 then
    raise exception '(l) FAILED: closing a non-pickup task touched the pickup tasks';
  end if;
  if exists (select 1 from public.task_event) then raise exception '(l) FAILED: trigger wrote an event'; end if;
  raise notice '(l) OK: both pickup tasks still pending, no events written';
end $$;
-- Re-open it so (#6) can show it is not touched by a pickup close either.
update public.task set status = 'pending', closed_at = null where task_type = 'task' and source_entity_id = :k1;

-- ── (m) Mark closes his copy (Mark done) → exactly Javier's copy closes ────
\echo '== (m) Mark closes his copy =='
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a"}', false);
update public.task set status = 'approved', submitted_at = now(), reviewed_at = now(), closed_at = now(), last_activity_at = now()
 where task_type = 'cash_envelope_pickup' and source_entity_id = :k1 and assigned_to = :mark;
reset role;

select t.assigned_to = :mark as is_mark, t.status, t.review_note, t.completed_flag, t.closed_at is not null as closed
  from public.task t where t.source_entity_id = :k1 order by t.task_type, is_mark desc;
select e.task_id = (select id from public.task where source_entity_id = :k1 and assigned_to = :javier) as on_javier_task,
       e.event, e.from_status, e.to_status, e.actor_id = :mark as actor_is_mark, e.detail
  from public.task_event e;
select assigned_to_user_id = :javier as javier_alert, resolved_at is not null as resolved, resolved_by from public.system_alert order by 1;

do $$
declare v_note text;
begin
  select review_note into v_note from public.task
   where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000001' and assigned_to = 'aaaaaaaa-0000-0000-0000-00000000000b';
  if v_note is distinct from 'Closed automatically - picked up by Mark Labella' then
    raise exception '(m) FAILED: review_note = %', v_note;
  end if;
  if (select count(*) from public.task where task_type = 'cash_envelope_pickup' and status = 'approved') <> 2 then
    raise exception '(m) FAILED: expected exactly 2 approved pickup tasks';
  end if;
  if (select count(*) from public.task_event) <> 1 then
    raise exception '(m) FAILED: expected exactly 1 task_event (no loop), got %', (select count(*) from public.task_event);
  end if;
  if (select count(*) from public.system_alert where resolved_at is not null) <> 1
     or exists (select 1 from public.system_alert where resolved_at is not null and assigned_to_user_id <> 'aaaaaaaa-0000-0000-0000-00000000000b') then
    raise exception '(m) FAILED: only Javier''s alert should be resolved by the trigger';
  end if;
  raise notice '(m) OK: Javier''s copy approved, note names "Mark Labella", 1 event, 1 alert resolved, no loop';
end $$;

-- ── #6 Same source_entity_id, other task type: untouched by a pickup close ──
do $$ begin
  if (select status from public.task where task_type = 'task' and source_entity_id = 'eeeeeeee-0000-0000-0000-000000000001') <> 'pending' then
    raise exception '#6 FAILED: other task type with the same source_entity_id was changed';
  end if;
  raise notice '#6 OK: the other-type task sharing source_entity_id is still pending';
end $$;

-- ── Closed is final: the key still refuses a new set after both are closed ──
do $$ begin
  begin
    insert into public.task (title, acceptance_criteria, task_type, source_entity_id, assigned_to, reviewer_id, source, due_date)
    values ('Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'eeeeeeee-0000-0000-0000-000000000001',
            'aaaaaaaa-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-00000000000a', 'auto', current_date);
    raise exception 'closed-key FAILED';
  exception when unique_violation then null;
  end;
  raise notice 'closed-key OK: a closed check gets no new task';
end $$;

-- ── Closer who CANNOT see the sibling (SECURITY DEFINER matters) ────────────
-- Demote Mark to a non-exec seat, raise a fresh pair, prove he cannot read
-- Javier's copy, then close his own: Javier's still closes.
\echo '== closer without visibility of the sibling =='
update public.user_profile set role = 'user' where id = :mark;
update public.functional_assignment set assigned_role = 'accounting_manager' where user_email = 'mark@example.com';
insert into public.task (title, acceptance_criteria, task_type, source_entity_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
select 'Pick up cash from envelope', 'x', 'cash_envelope_pickup', 'accounting_payment', :k3, a, :desiree, a, 'auto', current_date + 1
  from unnest(array[:mark, :javier]::uuid[]) a;
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a"}', false);
select count(*) as tasks_mark_can_see_for_k3 from public.task where source_entity_id = :k3;
update public.task set status = 'approved', closed_at = now() where source_entity_id = :k3 and assigned_to = :mark;
reset role;
do $$ begin
  if (select status from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000003' and assigned_to = 'aaaaaaaa-0000-0000-0000-00000000000b') <> 'approved' then
    raise exception 'definer FAILED: sibling not closed when closer cannot see it';
  end if;
  raise notice 'definer OK: sibling closed although the closer could not see it';
end $$;
update public.user_profile set role = 'admin' where id = :mark;
update public.functional_assignment set assigned_role = 'executive_director' where user_email = 'mark@example.com';

-- ── Already-cancelled sibling is not resurrected; other checks untouched ───
\echo '== cancelled sibling / other keys =='
insert into public.task (title, acceptance_criteria, task_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, status, due_date)
select 'Pick up cash from envelope', 'x', 'cash_envelope_pickup', :k4, a, :desiree, a, 'auto', s, current_date + 1
  from (values (:mark::uuid, 'pending'), (:javier::uuid, 'cancelled')) v(a, s);
insert into public.task (title, acceptance_criteria, task_type, source_entity_id, assigned_to, assigned_by, reviewer_id, source, due_date)
select 'Pick up cash from envelope', 'x', 'cash_envelope_pickup', :k2, a, :desiree, a, 'auto', current_date + 1
  from unnest(array[:mark, :javier]::uuid[]) a;
update public.task set status = 'approved' where source_entity_id = :k4 and assigned_to = :mark;
do $$ begin
  if (select status from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000004' and assigned_to = 'aaaaaaaa-0000-0000-0000-00000000000b') <> 'cancelled' then
    raise exception 'cancelled FAILED';
  end if;
  if (select count(*) from public.task where source_entity_id = 'eeeeeeee-0000-0000-0000-000000000002' and status = 'pending') <> 2 then
    raise exception 'other-key FAILED: another check''s tasks changed';
  end if;
  raise notice 'cancelled/other-key OK: cancelled copy stays cancelled; another check''s 2 tasks still pending';
end $$;

-- ── Money untouched ──────────────────────────────────────────────────────────
do $$ begin
  if (select h from money_before) is distinct from (
      select md5(string_agg(t::text, '|' order by t::text)) from (
        select p::text t from public.accounting_payment p union all select i::text from public.accounting_invoice i) s) then
    raise exception 'money FAILED: a payment or invoice row changed';
  end if;
  raise notice 'money OK: every payment and invoice row byte-identical before vs after';
end $$;

\echo '== final pickup task rows =='
select source_entity_id, (select first_name from public.user_profile where id = assigned_to) as assignee,
       status, completed_flag, review_note
  from public.task where task_type = 'cash_envelope_pickup' order by source_entity_id, assignee;
