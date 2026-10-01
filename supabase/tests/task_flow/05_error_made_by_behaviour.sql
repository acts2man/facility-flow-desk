-- Behavioural proof of 20260930184519_task_error_made_by, against a real
-- PostgreSQL server. Run with scripts/verify-task-sql.sh. NOT part of `npm test`.
-- Runs after 04_additions_behaviour.sql on the same throwaway cluster.
--
-- What it proves, in order:
--   1. optional: an Error Found report with no "made by" saves NULL and still
--      closes through Operations;
--   2. an Error Found report may name the person, and Operations may confirm
--      (by + at, together) without closing it;
--   3. confirmed_by / confirmed_at are a pair — one without the other is refused;
--   4. no other task type may carry any of the three new columns;
--   5. error_made_by must reference a real user_profile row.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

-- 1 ── optional ──────────────────────────────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by)
values ('88888888-0000-0000-0000-000000000001', 'error, nobody named', 'done', '2026-09-30', 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  assert (select error_made_by is null and error_made_by_confirmed_by is null and error_made_by_confirmed_at is null
            from task where id = '88888888-0000-0000-0000-000000000001'),
         'a report with no "made by" must store NULLs';
  -- Closing without touching the picker still works.
  update task set status = 'approved', error_closed_by = 'aaaaaaaa-0000-0000-0000-000000000003'
   where id = '88888888-0000-0000-0000-000000000001';
  assert (select status from task where id = '88888888-0000-0000-0000-000000000001') = 'approved';
end $$;
\echo '1. made-by is optional ..................... ok'

-- 2 ── name + confirm, without closing ───────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, error_made_by)
values ('88888888-0000-0000-0000-000000000002', 'error, named', 'done', '2026-09-30', 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
        'aaaaaaaa-0000-0000-0000-000000000002');
do $$ begin
  update task set error_made_by = 'aaaaaaaa-0000-0000-0000-000000000001',
                  error_made_by_confirmed_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                  error_made_by_confirmed_at = now()
   where id = '88888888-0000-0000-0000-000000000002';
  assert (select status from task where id = '88888888-0000-0000-0000-000000000002') = 'pending',
         'confirming the person must not close the report';
  -- Operations may also confirm "not a person": made_by NULL, but confirmed.
  update task set error_made_by = null where id = '88888888-0000-0000-0000-000000000002';
end $$;
\echo '2. name + confirm without closing .......... ok'

-- 3 ── confirmed pair ────────────────────────────────────────────────────────
do $$ begin
  begin
    update task set error_made_by_confirmed_at = null where id = '88888888-0000-0000-0000-000000000002';
    raise exception 'confirmed_by without confirmed_at must be refused';
  exception when check_violation then null; end;
  begin
    update task set error_made_by_confirmed_by = null where id = '88888888-0000-0000-0000-000000000002';
    raise exception 'confirmed_at without confirmed_by must be refused';
  exception when check_violation then null; end;
end $$;
\echo '3. confirmed by/at are a pair .............. ok'

-- 4 ── other task types cannot carry the columns ─────────────────────────────
-- Each refusal must come from task_error_fields_check itself, not from some
-- other constraint the statement happens to trip.
create function pg_temp.refused_by(stmt text) returns text language plpgsql as $$
declare c text;
begin
  execute stmt;
  return null;
exception when check_violation then
  get stacked diagnostics c = constraint_name;
  return c;
end $$;
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, reviewer_id)
values ('88888888-0000-0000-0000-000000000003', 'plain task', 'done', '2026-09-30', 'task',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002');
do $$ begin
  assert pg_temp.refused_by($s$update task set error_made_by = 'aaaaaaaa-0000-0000-0000-000000000002'
     where id = '88888888-0000-0000-0000-000000000003'$s$) = 'task_error_fields_check',
     'error_made_by on a plain task must be refused';
  assert pg_temp.refused_by($s$update task set error_made_by_confirmed_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                    error_made_by_confirmed_at = now()
     where id = '88888888-0000-0000-0000-000000000003'$s$) = 'task_error_fields_check',
     'error_made_by_confirmed_* on a plain task must be refused';
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, error_made_by)
    values ('approval w/ made by', 'done', '2026-09-30', 'approval_request',
            'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
            'aaaaaaaa-0000-0000-0000-000000000002')$s$) = 'task_error_fields_check',
     'error_made_by on an approval request must be refused';
  -- Control: the same approval insert WITHOUT the column is accepted, so the
  -- refusal above is the new column and nothing else.
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by)
    values ('approval control', 'done', '2026-09-30', 'approval_request',
            'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001')$s$) is null;
end $$;
\echo '4. non-error tasks refuse the columns ...... ok'

-- 5 ── foreign key ───────────────────────────────────────────────────────────
do $$ begin
  begin
    update task set error_made_by = 'deadbeef-0000-0000-0000-000000000000'
     where id = '88888888-0000-0000-0000-000000000002';
    raise exception 'error_made_by must reference user_profile';
  exception when foreign_key_violation then null; end;
end $$;
\echo '5. made-by references user_profile ......... ok'

\echo 'ALL ERROR MADE-BY PROOFS PASSED'
