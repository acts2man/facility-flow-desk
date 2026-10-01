-- Behavioural proof of 20260908120000_task_error_found_and_self_close, against
-- a real PostgreSQL server. Run with scripts/verify-task-sql.sh (throwaway
-- cluster; nothing here touches the live database). NOT part of `npm test`.
--
-- What it proves, in order:
--   1. the backfill: manual + timecard_reject nulls become 'task'; the ACH
--      rollup null and the detector name are left alone;
--   2. self-approval collapse: 'submitted' with reviewer = assignee lands as
--      'approved' with the close stamps set and completed_by untouched;
--   3. an outside reviewer keeps the review step exactly as before;
--   4. an Error Found report cannot reach 'approved' without error_closed_by,
--      and its null reviewer can never trip rule 2;
--   5. the compare-and-set close works, and a second closer matches nothing;
--   6. the Error Found columns are refused on any other task type;
--   7. reopen clears the completion timestamp, and re-approval re-stamps it;
--   8. the view carries task_type and the Pacific month buckets;
--   9. the operations token seed lands on exactly one row and is idempotent.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

-- 1 ── backfill ──────────────────────────────────────────────────────────────
do $$ begin
  assert (select task_type from task where id = '11111111-0000-0000-0000-000000000001') = 'task',
         'manual null task_type must be backfilled to task';
  assert (select task_type from task where id = '11111111-0000-0000-0000-000000000002') = 'task',
         'timecard_reject null task_type must be backfilled to task';
  assert (select task_type from task where id = '11111111-0000-0000-0000-000000000003') is null,
         'auto (ACH rollup) null task_type must be left alone';
  assert (select task_type from task where id = '11111111-0000-0000-0000-000000000004') = 'billing_delivery',
         'detector task_type must be left alone';
  assert (select task_type from task where id = '11111111-0000-0000-0000-000000000005') = 'approval_request',
         'approval_request must be left alone';
end $$;
\echo '1. backfill ................................ ok'

-- 2 ── self-approval collapse ────────────────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, reviewer_id)
values ('22222222-0000-0000-0000-000000000001', 'self-reviewed', 'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'task',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001');
update task set status = 'submitted', submitted_at = now() where id = '22222222-0000-0000-0000-000000000001';
do $$ declare r task; begin
  select * into r from task where id = '22222222-0000-0000-0000-000000000001';
  assert r.status = 'approved',            'reviewer = assignee: submitted must collapse to approved';
  assert r.closed_at is not null,          'self-close must stamp closed_at';
  assert r.reviewed_at is not null,        'self-close must stamp reviewed_at';
  assert r.first_submitted_at is not null, 'self-close must stamp first_submitted_at';
  assert r.completed_datetime is not null, 'self-close must stamp completed_datetime';
  assert r.completed_flag = true,          'self-close must set completed_flag';
  assert r.completed_by is null,           'legacy completed_by must NOT be written';
end $$;
-- INSERT path too: a row born 'submitted' with reviewer = assignee is approved on arrival.
insert into task (id, title, acceptance_criteria, due_date, task_type, status, assigned_to, reviewer_id)
values ('22222222-0000-0000-0000-000000000002', 'born submitted', 'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'task', 'submitted',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  assert (select status from task where id = '22222222-0000-0000-0000-000000000002') = 'approved',
         'insert path: submitted with reviewer = assignee must be approved';
end $$;
\echo '2. self-approval collapse .................. ok'

-- 3 ── outside reviewer keeps the review step ───────────────────────────────
update task set status = 'submitted', submitted_at = now() where id = '11111111-0000-0000-0000-000000000001';
do $$ declare r task; begin
  select * into r from task where id = '11111111-0000-0000-0000-000000000001';
  assert r.status = 'submitted',     'reviewer <> assignee: must stay submitted';
  assert r.closed_at is null,        'reviewer <> assignee: closed_at must stay null';
  assert r.completed_flag = false,   'reviewer <> assignee: completed_flag must stay false';
end $$;
-- Creator = assignee with an OUTSIDE reviewer is NOT a self-close (the rule is
-- reviewer = assignee, creator is irrelevant).
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, reviewer_id)
values ('33333333-0000-0000-0000-000000000001', 'self-created, outside reviewer', 'done', (now() at time zone 'America/Los_Angeles')::date + 30, 'task',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002');
update task set status = 'submitted' where id = '33333333-0000-0000-0000-000000000001';
do $$ begin
  assert (select status from task where id = '33333333-0000-0000-0000-000000000001') = 'submitted',
         'assigned_by = assigned_to with an outside reviewer must keep the review step';
end $$;
\echo '3. outside reviewer unchanged .............. ok'

-- 4 ── Error Found cannot self-close ─────────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by,
                  error_what_wrong, error_what_affected)
values ('44444444-0000-0000-0000-000000000001', 'payment on wrong invoice', 'reposted', (now() at time zone 'America/Los_Angeles')::date + 30, 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
        'Payment posted to INV-0042 instead of INV-0043', 'Resident statement for September');
do $$ begin
  assert (select reviewer_id from task where id = '44444444-0000-0000-0000-000000000001') is null,
         'error_found has no reviewer';
  assert (select error_corrected from task where id = '44444444-0000-0000-0000-000000000001') = false,
         'error_corrected defaults to false';
  -- The assignee-seat self-close write (what submitMutation does on a reviewer-less task).
  begin
    update task set status = 'approved', closed_at = now(), reviewed_at = now()
     where id = '44444444-0000-0000-0000-000000000001';
    raise exception 'error_found reached approved without error_closed_by';
  exception when check_violation then null;
  end;
  assert (select status from task where id = '44444444-0000-0000-0000-000000000001') = 'pending',
         'error_found must still be pending after the refused self-close';
  -- 'submitted' with a null reviewer never trips rule 1 either.
  update task set status = 'submitted' where id = '44444444-0000-0000-0000-000000000001';
  assert (select status from task where id = '44444444-0000-0000-0000-000000000001') = 'submitted',
         'null reviewer must never collapse to approved';
  update task set status = 'pending' where id = '44444444-0000-0000-0000-000000000001';
end $$;
\echo '4. error_found refuses self-close .......... ok'

-- 5 ── compare-and-set close by Operations ──────────────────────────────────
do $$ declare n int; begin
  -- What claimErrorFoundClose sends: patch WHERE id AND status = 'pending' AND task_type = 'error_found'.
  update task set status = 'approved', error_closed_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                  error_corrected = true, closed_at = now(), reviewed_at = now()
   where id = '44444444-0000-0000-0000-000000000001' and status = 'pending' and task_type = 'error_found';
  get diagnostics n = row_count;
  assert n = 1, 'first close must claim the row';
  assert (select status from task where id = '44444444-0000-0000-0000-000000000001') = 'approved',
         'closed error_found must be approved';
  assert (select completed_datetime from task where id = '44444444-0000-0000-0000-000000000001') is not null,
         'closed error_found must carry completed_datetime';
  -- Second closer, same write: matches nothing, overwrites nothing.
  update task set status = 'approved', error_closed_by = 'aaaaaaaa-0000-0000-0000-000000000002', closed_at = now()
   where id = '44444444-0000-0000-0000-000000000001' and status = 'pending' and task_type = 'error_found';
  get diagnostics n = row_count;
  assert n = 0, 'second close must match nothing';
  assert (select error_closed_by from task where id = '44444444-0000-0000-0000-000000000001')
         = 'aaaaaaaa-0000-0000-0000-000000000003', 'first closer must be the one on record';
end $$;
\echo '5. compare-and-set close ................... ok'

-- 6 ── Error Found columns refused on other types ───────────────────────────
do $$ begin
  begin
    update task set error_what_wrong = 'x' where id = '11111111-0000-0000-0000-000000000002';
    raise exception 'error_what_wrong accepted on a plain task';
  exception when check_violation then null;
  end;
  begin
    update task set error_corrected = true where id = '11111111-0000-0000-0000-000000000005';
    raise exception 'error_corrected accepted on an approval request';
  exception when check_violation then null;
  end;
end $$;
\echo '6. error fields only on error_found ........ ok'

-- 7 ── reopen clears the completion stamp; re-approval re-stamps ────────────
do $$ declare first_close timestamptz; begin
  select completed_datetime into first_close from task where id = '22222222-0000-0000-0000-000000000001';
  update task set status = 'pending', closed_at = null, reviewed_at = null
   where id = '22222222-0000-0000-0000-000000000001';
  assert (select completed_datetime from task where id = '22222222-0000-0000-0000-000000000001') is null,
         'reopen must clear completed_datetime';
  assert (select completed_flag from task where id = '22222222-0000-0000-0000-000000000001') = false,
         'reopen must clear completed_flag';
  perform pg_sleep(0.01);
  update task set status = 'submitted' where id = '22222222-0000-0000-0000-000000000001';
  assert (select status from task where id = '22222222-0000-0000-0000-000000000001') = 'approved',
         'resubmit after reopen must self-close again';
  assert (select completed_datetime from task where id = '22222222-0000-0000-0000-000000000001') > first_close,
         're-approval must stamp a NEW completed_datetime';
end $$;
\echo '7. reopen / re-approve ..................... ok'

-- 8 ── view ─────────────────────────────────────────────────────────────────
do $$ declare r record; begin
  select * into r from v_task_metrics where task_id = '44444444-0000-0000-0000-000000000001';
  assert r.task_type = 'error_found',                       'view must expose task_type';
  assert r.error_corrected = true,                          'view must expose error_corrected';
  assert r.created_month = to_char(now() at time zone 'America/Los_Angeles', 'YYYY-MM'),
         'created_month must be the Pacific month';
  assert r.closed_month = r.created_month,                  'closed_month must be set on a closed row';
  select * into r from v_task_metrics where task_id = '11111111-0000-0000-0000-000000000002';
  assert r.closed_month is null,                            'closed_month must be null on an open row';
  assert r.days_late is not null and r.is_overdue = false,  'pre-existing columns must still be there';
end $$;
\echo '8. v_task_metrics .......................... ok'

-- 9 ── operations routing token seed ────────────────────────────────────────
do $$ declare n int; begin
  select count(*) into n from functional_assignment
   where coalesce(additional_roles,'[]'::jsonb) ? 'operations';
  assert n = 1, 'exactly one row must hold the operations token';
  assert (select additional_roles from functional_assignment where user_email = 'ninaj1984@gmail.com')
         = '["operations"]'::jsonb, 'token must be on Nina, appended to her additional roles';
  assert (select assigned_role from functional_assignment where user_email = 'ninaj1984@gmail.com')
         = 'executive_director', 'primary role must be untouched';
  assert (select additional_roles from functional_assignment where user_email = 'reviewer@example.com')
         = '[]'::jsonb, 'the other exec must not get the token';
end $$;
-- Idempotent: running the seed again adds nothing and its guard still passes.
\i :seed_path
do $$ begin
  assert (select additional_roles from functional_assignment where user_email = 'ninaj1984@gmail.com')
         = '["operations"]'::jsonb, 'seed must be idempotent';
end $$;
-- On a database with NO Operations account (a preview branch) the seed must be
-- a no-op that does not raise — nothing to verify there.
delete from functional_assignment where user_email = 'ninaj1984@gmail.com';
\i :seed_path
do $$ begin
  assert (select count(*) from functional_assignment where coalesce(additional_roles,'[]'::jsonb) ? 'operations') = 0,
         'seed must not invent a holder on a database without the account';
end $$;
\echo '9. operations token seed ................... ok'
\echo
\echo 'ALL TASK-FLOW PROOFS PASSED'
