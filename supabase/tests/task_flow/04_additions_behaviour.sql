-- Behavioural proof of 20260909120000 + 20260909120100, against a real
-- PostgreSQL server. Run with scripts/verify-task-sql.sh. NOT part of `npm test`.
--
-- What it proves, in order:
--   1. the acknowledgment pair: both columns or neither; it gates nothing;
--   2. task.department accepts only the three departments;
--   3. task_reassignment_request: one open request per task, a decline needs
--      a reason, resolution columns follow the status;
--   4. the four routing seats were seeded and resolve to active users;
--   5. the verification target view: MasterCare + Anthem only, has_anthem
--      flags the ones missing a policy, facility from the placement chain;
--   6. the generator: dry run writes nothing; business day 1 raises only
--      slot 1; day 3 raises slots 1..3; day 6+ raises the rest; every rerun
--      is a no-op; nothing for the non-Anthem, discharged or private-pay
--      profiles; assignee = the configured seat; due = slot day + 3 business
--      days; created + alert rows written; the unique index refuses a dup;
--   7. the trigger's Rule 3: no close without an outcome; the outcome
--      columns are refused on any other task type;
--   8. the month summary counts;
--   9. a missing seat routes to the platform owner and says so.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

-- 1 ── acknowledgment ────────────────────────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, reviewer_id)
values ('77777777-0000-0000-0000-000000000001', 'to acknowledge', 'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'task',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002');
do $$ begin
  begin
    update task set acknowledged_at = now() where id = '77777777-0000-0000-0000-000000000001';
    raise exception 'acknowledged_at without acknowledged_by must be refused';
  exception when check_violation then null; end;
  update task set acknowledged_at = now(), acknowledged_by = 'aaaaaaaa-0000-0000-0000-000000000001'
   where id = '77777777-0000-0000-0000-000000000001';
  -- It is a receipt, not a gate: the task still submits and approves.
  update task set status = 'submitted' where id = '77777777-0000-0000-0000-000000000001';
  update task set status = 'approved'  where id = '77777777-0000-0000-0000-000000000001';
  assert (select status from task where id = '77777777-0000-0000-0000-000000000001') = 'approved';
  -- An unacknowledged task closes exactly the same way.
  update task set status = 'pending', acknowledged_at = null, acknowledged_by = null, closed_at = null
   where id = '77777777-0000-0000-0000-000000000001';
  update task set status = 'submitted' where id = '77777777-0000-0000-0000-000000000001';
  update task set status = 'approved'  where id = '77777777-0000-0000-0000-000000000001';
  assert (select status from task where id = '77777777-0000-0000-0000-000000000001') = 'approved',
         'an unacknowledged task must still close';
end $$;
\echo '1. acknowledgment .......................... ok'

-- 2 ── department vocabulary ─────────────────────────────────────────────────
do $$ begin
  begin
    insert into task (title, acceptance_criteria, due_date, task_type, department) values ('x', 'y', (now() at time zone 'America/Los_Angeles')::date + 30, 'task', 'marketing');
    raise exception 'unknown department must be refused';
  exception when check_violation then null; end;
  insert into task (id, title, acceptance_criteria, due_date, task_type, department, assigned_to, assigned_by)
  values ('77777777-0000-0000-0000-000000000002', 'dept task', 'y', (now() at time zone 'America/Los_Angeles')::date + 30, 'task', 'accounting',
          'aaaaaaaa-0000-0000-0000-000000000012', 'aaaaaaaa-0000-0000-0000-000000000001');
end $$;
\echo '2. department vocabulary ................... ok'

-- 3 ── reassignment requests ─────────────────────────────────────────────────
do $$ declare v_id uuid; begin
  insert into task_reassignment_request (task_id, requested_by, reason, previous_assignee_id)
  values ('77777777-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000012', 'belongs to resident services',
          'aaaaaaaa-0000-0000-0000-000000000012')
  returning id into v_id;
  begin
    insert into task_reassignment_request (task_id, requested_by, reason)
    values ('77777777-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000012', 'again');
    raise exception 'a second open request on the same task must be refused';
  exception when unique_violation then null; end;
  begin
    insert into task_reassignment_request (task_id, requested_by, reason)
    values ('77777777-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '   ');
    raise exception 'an empty reason must be refused';
  exception when check_violation then null; end;
  begin
    update task_reassignment_request set status = 'declined', resolved_by = 'aaaaaaaa-0000-0000-0000-000000000014', resolved_at = now()
     where id = v_id;
    raise exception 'a decline without a reason must be refused';
  exception when check_violation then null; end;
  begin
    update task_reassignment_request set status = 'reassigned', resolved_by = 'aaaaaaaa-0000-0000-0000-000000000014', resolved_at = now()
     where id = v_id;
    raise exception 'a reassignment without new_assignee_id must be refused';
  exception when check_violation then null; end;
  -- The request never moved the task.
  assert (select assigned_to from task where id = '77777777-0000-0000-0000-000000000002') = 'aaaaaaaa-0000-0000-0000-000000000012',
         'a request must not change assigned_to';
  update task_reassignment_request
     set status = 'declined', resolved_by = 'aaaaaaaa-0000-0000-0000-000000000014', resolved_at = now(), resolution_note = 'stays'
   where id = v_id;
  -- Once resolved, a new request may be opened.
  insert into task_reassignment_request (task_id, requested_by, reason)
  values ('77777777-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000012', 'try again');
  assert (select count(*) from task_reassignment_request where task_id = '77777777-0000-0000-0000-000000000002') = 2;
end $$;
\echo '3. reassignment requests ................... ok'

-- 4 ── routing seats seeded ──────────────────────────────────────────────────
do $$ begin
  assert (select count(*) from app_config where key like 'task_department_default_%') = 3, 'three department seats';
  assert (select value from app_config where key = 'task_department_default_resident_services') = 'sacramentoseniorcare1@gmail.com';
  assert (select value from app_config where key = 'task_department_default_accounting')        = 'bookkeeping.department02@gmail.com';
  assert (select value from app_config where key = 'task_department_default_office')            = 'tikotikocaesther@gmail.com';
  assert (select value from app_config where key = 'insurance_verification_default_assignee')   = 'sacramentoseniorcare1@gmail.com';
end $$;
\echo '4. routing seats seeded .................... ok'

-- 5 ── verification target view ─────────────────────────────────────────────
do $$ begin
  assert (select count(*) from v_insurance_verification_targets) = 11, 'eleven active MasterCare profiles on active residents';
  assert (select count(*) from v_insurance_verification_targets where has_anthem) = 10, 'ten with Anthem';
  assert (select resident_name from v_insurance_verification_targets where not has_anthem) = 'Res Ident11', 'r11 flagged as missing Anthem';
  assert not exists (select 1 from v_insurance_verification_targets where resident_id = 'cccccccc-0000-0000-0000-000000000012'), 'discharged excluded';
  assert not exists (select 1 from v_insurance_verification_targets where resident_id = 'cccccccc-0000-0000-0000-000000000013'), 'private pay excluded';
  assert (select facility_id from v_insurance_verification_targets where resident_id = 'cccccccc-0000-0000-0000-000000000001') = 'ffffffff-0000-0000-0000-000000000001',
         'facility from Assignment → Bed → Room';
  assert (select facility_id from v_insurance_verification_targets where resident_id = 'cccccccc-0000-0000-0000-000000000002') is null,
         'no placement → no facility (never resident.assigned_facility_id)';
end $$;
\echo '5. verification target view ................ ok'

-- 6 ── the generator ─────────────────────────────────────────────────────────
-- September 2026: the 1st is a Tuesday. Business days 1..5 are Sep 1,2,3,4,7
-- (Mon 7th is Labor Day, but the helper is weekday-only, so it counts).
do $$ declare n int; d date; begin
  -- helpers
  assert business_day_index_in_month('2026-09-01') = 1;
  assert business_day_index_in_month('2026-09-05') = 4, 'Saturday the 5th counts the 4 weekdays before it';
  assert business_day_index_in_month('2026-09-08') = 6;
  assert nth_business_day_of_month('2026-09-01', 1) = '2026-09-01';
  assert nth_business_day_of_month('2026-09-01', 5) = '2026-09-07';
  assert nth_business_day_of_month('2026-08-01', 1) = '2026-08-03', 'August 2026 opens on a Saturday';

  -- dry run: a plan, no rows
  select count(*) into n from generate_insurance_verification_tasks(true, '2026-09-01');
  assert n = 2, format('dry run on day 1 plans slot 1 only (2 of 10), got %s', n);
  assert (select count(*) from task where task_type = 'insurance_verification') = 0, 'dry run must write nothing';

  -- day 1: slot 1 only
  perform generate_insurance_verification_tasks(false, '2026-09-01');
  assert (select count(*) from task where task_type = 'insurance_verification') = 2, 'day 1 raises 2';
  -- same day again: nothing new
  perform generate_insurance_verification_tasks(false, '2026-09-01');
  assert (select count(*) from task where task_type = 'insurance_verification') = 2, 'rerun is a no-op';
  -- day 3: slots 1..3
  perform generate_insurance_verification_tasks(false, '2026-09-03');
  assert (select count(*) from task where task_type = 'insurance_verification') = 6, 'day 3 has 6';
  -- Saturday the 5th: business day 4 (Friday) was never run, so its slot is
  -- caught up now — a missed day is never a missed month — but nothing beyond.
  perform generate_insurance_verification_tasks(false, '2026-09-05');
  assert (select count(*) from task where task_type = 'insurance_verification') = 8, 'Saturday catches up slot 4 and opens nothing new';
  perform generate_insurance_verification_tasks(false, '2026-09-06');
  assert (select count(*) from task where task_type = 'insurance_verification') = 8, 'Sunday opens nothing';
  -- day 6+: everything
  perform generate_insurance_verification_tasks(false, '2026-09-08');
  assert (select count(*) from task where task_type = 'insurance_verification') = 10, 'all ten by day 6';
  perform generate_insurance_verification_tasks(false, '2026-09-20');
  assert (select count(*) from task where task_type = 'insurance_verification') = 10, 'later runs add nothing';

  -- who, what, when
  assert (select count(distinct assigned_to) from task where task_type = 'insurance_verification') = 1;
  assert (select distinct assigned_to from task where task_type = 'insurance_verification') = 'aaaaaaaa-0000-0000-0000-000000000011', 'assigned to the configured seat';
  assert (select count(*) from task where task_type = 'insurance_verification' and verification_period = '2026-09') = 10;
  assert (select count(*) from task where task_type = 'insurance_verification' and source_entity_type = 'billing_profile') = 10;
  assert (select count(*) from task where task_type = 'insurance_verification' and resident_id is not null) = 10, 'every task links its resident';
  assert not exists (select 1 from task where task_type = 'insurance_verification' and resident_id in
                     ('cccccccc-0000-0000-0000-000000000011', 'cccccccc-0000-0000-0000-000000000012', 'cccccccc-0000-0000-0000-000000000013')),
         'no task for the non-Anthem, discharged or private-pay profiles';
  -- slot 1 = business day 1 (Sep 1) → due 3 business days later (Sep 4)
  select min(due_date) into d from task where task_type = 'insurance_verification';
  assert d = '2026-09-04', format('slot 1 due Sep 4, got %s', d);
  select max(due_date) into d from task where task_type = 'insurance_verification';
  assert d = '2026-09-10', format('slot 5 (Sep 7) due Sep 10, got %s', d);
  assert (select count(*) from task_event where event = 'created' and detail like 'insurance verification · 2026-09 · slot % of 5 · assigned to sacramentoseniorcare1@gmail.com') = 10;
  assert (select count(*) from task_event where event = 'routing_warning') = 0, 'configured seat → no warning';
  assert (select count(*) from system_alert where alert_type = 'task_assigned' and task_id is not null and notified_at is null) = 10,
         'one digest-ready alert per task';
  assert (select count(*) from task where task_type = 'insurance_verification' and facility_id = 'ffffffff-0000-0000-0000-000000000001') = 1;

  -- the unique index is the last line of defence
  begin
    insert into task (title, acceptance_criteria, due_date, task_type, source, source_entity_type, source_entity_id, verification_period)
    select 'dup', 'x', (now() at time zone 'America/Los_Angeles')::date + 30, 'insurance_verification', 'auto', 'billing_profile', source_entity_id, '2026-09'
      from task where task_type = 'insurance_verification' limit 1;
    raise exception 'a second task for the same profile and month must be refused';
  exception when unique_violation then null; end;
end $$;
\echo '6. generator (stagger + idempotency) ....... ok'

-- 7 ── close only with an outcome ────────────────────────────────────────────
do $$ declare v uuid; begin
  select id into v from task where task_type = 'insurance_verification' order by due_date, id limit 1;
  begin
    update task set status = 'approved' where id = v;
    raise exception 'closing without an outcome must be refused';
  exception when check_violation then null; end;
  begin
    update task set verification_outcome = 'maybe' where id = v;
    raise exception 'an unknown outcome must be refused';
  exception when check_violation then null; end;
  update task set status = 'approved', verification_outcome = 'active', verification_note = 'ok' where id = v;
  assert (select status from task where id = v) = 'approved';
  assert (select completed_datetime from task where id = v) is not null;
  -- the outcome columns belong to insurance_verification rows only
  begin
    update task set verification_outcome = 'active' where id = '77777777-0000-0000-0000-000000000002';
    raise exception 'verification_outcome on a plain task must be refused';
  exception when check_violation then null; end;
  begin
    insert into task (title, acceptance_criteria, due_date, task_type) values ('no period', 'x', (now() at time zone 'America/Los_Angeles')::date + 30, 'insurance_verification');
    raise exception 'an insurance_verification row without a period must be refused';
  exception when check_violation then null; end;
  -- error_found rule 2 still stands after the function replacement
  begin
    insert into task (title, acceptance_criteria, due_date, task_type, status) values ('err', 'x', (now() at time zone 'America/Los_Angeles')::date + 30, 'error_found', 'approved');
    raise exception 'rule 2 must survive';
  exception when check_violation then null; end;
end $$;
\echo '7. close only with an outcome .............. ok'

-- 8 ── month summary ─────────────────────────────────────────────────────────
do $$ declare r record; begin
  update task set status = 'approved', verification_outcome = 'lapsed', verification_note = 'termed'
   where id = (select id from task where task_type = 'insurance_verification' and status = 'pending' order by id limit 1);
  update task set status = 'cancelled'
   where id = (select id from task where task_type = 'insurance_verification' and status = 'pending' order by id limit 1);
  select * into r from insurance_verification_month_summary('2026-09');
  assert r.targets = 10,          format('targets %s', r.targets);
  assert r.raised = 10,           format('raised %s', r.raised);
  assert r.verified_active = 1,   format('verified %s', r.verified_active);
  assert r.lapsed = 1,            format('lapsed %s', r.lapsed);
  assert r.unable_to_verify = 0;
  assert r.outstanding = 7,       format('outstanding %s', r.outstanding);
  assert r.cancelled = 1;
  select * into r from insurance_verification_month_summary('2026-08');
  assert r.raised = 0 and r.targets = 10, 'an empty month still reports current targets';
end $$;
\echo '8. month summary ........................... ok'

-- 9 ── missing seat → platform owner + warning ───────────────────────────────
do $$ begin
  update app_config set value = 'nobody@example.com' where key = 'insurance_verification_default_assignee';
  -- a new profile becomes affected mid-month; the next run picks it up
  insert into public.resident (id, first_name, last_name, status) values ('cccccccc-0000-0000-0000-000000000021', 'New', 'Admit', 'active');
  insert into public.billing_profile (id, resident_id, payer_alias_id) values ('dddddddd-0000-0000-0000-000000000021', 'cccccccc-0000-0000-0000-000000000021', 'bbbbbbbb-0000-0000-0000-000000000001');
  insert into public.insurance_policy (resident_id, policy_name, status) values ('cccccccc-0000-0000-0000-000000000021', 'Anthem Blue Cross (Medi-Cal)', 'active');
  perform generate_insurance_verification_tasks(false, '2026-09-21');
  assert (select assigned_to from task where source_entity_id = 'dddddddd-0000-0000-0000-000000000021') = 'aaaaaaaa-0000-0000-0000-000000000014',
         'unresolvable seat → platform owner';
  assert (select count(*) from task_event e join task t on t.id = e.task_id
           where e.event = 'routing_warning' and t.source_entity_id = 'dddddddd-0000-0000-0000-000000000021') = 1,
         'the fallback is written to the record';
  assert (select count(*) from task where task_type = 'insurance_verification') = 11, 'still one per profile';
end $$;
\echo '9. missing seat → owner + warning .......... ok'
\echo 'ALL ADDITION PROOFS PASSED'
