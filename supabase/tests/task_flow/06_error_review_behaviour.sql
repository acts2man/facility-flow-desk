-- Behavioural proof of 20261031153915_task_error_review_outcome_and_type,
-- against a real PostgreSQL server. Run with scripts/verify-task-sql.sh. NOT
-- part of `npm test`. Runs after 05_error_made_by_behaviour.sql on the same
-- throwaway cluster, so the rows those files left behind are the "existing
-- rows" this migration must not break.
--
-- What it proves, in order:
--   1. existing rows: every new column is NULL (= needs review) and every row
--      written by the earlier proofs still passes the re-stated checks;
--   2. a new report saves with no outcome and no type, and still closes
--      through Operations (no regression on the close path);
--   3. Operations can decide (outcome + by + at together) on an OPEN report
--      without closing it, and on a CLOSED report;
--   4. outcome and decider are tied: a decision needs by + at, by + at need a
--      decision, and moving back to needs review needs them cleared;
--   5. only the three outcome values and the six type values are accepted;
--   6. no other task type may carry any of the four new columns;
--   7. error_review_decided_by must reference a real user_profile row.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

create function pg_temp.refused_by(stmt text) returns text language plpgsql as $$
declare c text;
begin
  execute stmt;
  return null;
exception when check_violation then
  get stacked diagnostics c = constraint_name;
  return c;
end $$;

-- 1 ── existing rows ─────────────────────────────────────────────────────────
do $$ begin
  assert (select count(*) from task) > 0, 'the earlier proofs must have left rows behind';
  assert (select count(*) from task
           where error_review_outcome is not null or error_review_decided_by is not null
              or error_review_decided_at is not null or error_type is not null) = 0,
         'every existing row must read NULL in the four new columns';
  -- The constraints were added VALIDATED, so a no-op touch of every row would
  -- raise if any existing row broke them.
  update task set title = title;
end $$;
\echo '1. existing rows untouched and valid ....... ok'

-- 2 ── no outcome, no type: still saves and closes ───────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by)
values ('99999999-0000-0000-0000-000000000001', 'possible correction, undecided', 'done', '2026-10-08', 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  assert (select error_review_outcome is null and error_type is null
            from task where id = '99999999-0000-0000-0000-000000000001'),
         'a new report must store NULL outcome and type';
  update task set status = 'approved', error_closed_by = 'aaaaaaaa-0000-0000-0000-000000000003'
   where id = '99999999-0000-0000-0000-000000000001';
  assert (select status from task where id = '99999999-0000-0000-0000-000000000001') = 'approved',
         'closing with no outcome must still work';
end $$;
\echo '2. undecided report saves and closes ....... ok'

-- 3 ── decide on open and on closed reports ──────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, error_type)
values ('99999999-0000-0000-0000-000000000002', 'possible correction, typed', 'done', '2026-10-08', 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'wrong_amount');
do $$ begin
  update task set error_review_outcome = 'confirmed_error',
                  error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                  error_review_decided_at = now()
   where id = '99999999-0000-0000-0000-000000000002';
  assert (select status from task where id = '99999999-0000-0000-0000-000000000002') = 'pending',
         'deciding the outcome must not close the report';
  -- Changing the decision re-stamps who and when.
  update task set error_review_outcome = 'not_an_error',
                  error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                  error_review_decided_at = now()
   where id = '99999999-0000-0000-0000-000000000002';
  -- The report closed in step 2 can be decided after the fact.
  update task set error_review_outcome = 'confirmed_error',
                  error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                  error_review_decided_at = now()
   where id = '99999999-0000-0000-0000-000000000001';
  assert (select status from task where id = '99999999-0000-0000-0000-000000000001') = 'approved';
  -- Back to needs review: outcome NULL (or 'needs_review') with the pair cleared.
  update task set error_review_outcome = null, error_review_decided_by = null, error_review_decided_at = null
   where id = '99999999-0000-0000-0000-000000000002';
  update task set error_review_outcome = 'needs_review'
   where id = '99999999-0000-0000-0000-000000000002';
end $$;
\echo '3. decide on open and closed reports ....... ok'

-- 4 ── outcome and decider are tied ──────────────────────────────────────────
do $$ begin
  assert pg_temp.refused_by($s$update task set error_review_outcome = 'confirmed_error'
     where id = '99999999-0000-0000-0000-000000000002'$s$) = 'task_error_review_decided_check',
     'a decision without by/at must be refused';
  assert pg_temp.refused_by($s$update task set error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                    error_review_decided_at = now()
     where id = '99999999-0000-0000-0000-000000000002'$s$) = 'task_error_review_decided_check',
     'by/at on an undecided report must be refused';
  assert pg_temp.refused_by($s$update task set error_review_outcome = 'not_an_error',
                    error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003'
     where id = '99999999-0000-0000-0000-000000000002'$s$) = 'task_error_review_decided_check',
     'decided_by without decided_at must be refused';
  assert pg_temp.refused_by($s$update task set error_review_outcome = 'not_an_error',
                    error_review_decided_at = now()
     where id = '99999999-0000-0000-0000-000000000002'$s$) = 'task_error_review_decided_check',
     'decided_at without decided_by must be refused';
  assert pg_temp.refused_by($s$update task set error_review_outcome = null
     where id = '99999999-0000-0000-0000-000000000001'$s$) = 'task_error_review_decided_check',
     'moving back to needs review without clearing by/at must be refused';
end $$;
\echo '4. outcome and decider are tied ............ ok'

-- 5 ── allowed values ────────────────────────────────────────────────────────
do $$ begin
  -- No decider, so task_error_review_decided_check is satisfied and the
  -- refusal can only come from the value check.
  assert pg_temp.refused_by($s$update task set error_review_outcome = 'maybe'
     where id = '99999999-0000-0000-0000-000000000002'$s$) = 'task_error_review_outcome_check',
     'an unknown outcome must be refused';
  assert pg_temp.refused_by($s$update task set error_type = 'typo'
     where id = '99999999-0000-0000-0000-000000000002'$s$) = 'task_error_type_check',
     'an unknown type must be refused';
  -- Every listed type is accepted.
  update task set error_type = 'wrong_account_or_invoice' where id = '99999999-0000-0000-0000-000000000002';
  update task set error_type = 'payment_not_posted'       where id = '99999999-0000-0000-0000-000000000002';
  update task set error_type = 'wrong_amount'             where id = '99999999-0000-0000-0000-000000000002';
  update task set error_type = 'check_not_logged'         where id = '99999999-0000-0000-0000-000000000002';
  update task set error_type = 'wrong_status_or_coding'   where id = '99999999-0000-0000-0000-000000000002';
  update task set error_type = 'other'                    where id = '99999999-0000-0000-0000-000000000002';
  update task set error_type = null                       where id = '99999999-0000-0000-0000-000000000002';
end $$;
\echo '5. only listed outcomes and types .......... ok'

-- 6 ── other task types cannot carry the columns ─────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, reviewer_id)
values ('99999999-0000-0000-0000-000000000003', 'plain task', 'done', '2026-10-08', 'task',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002');
do $$ begin
  assert pg_temp.refused_by($s$update task set error_type = 'other'
     where id = '99999999-0000-0000-0000-000000000003'$s$) = 'task_error_fields_check',
     'error_type on a plain task must be refused';
  assert pg_temp.refused_by($s$update task set error_review_outcome = 'needs_review'
     where id = '99999999-0000-0000-0000-000000000003'$s$) = 'task_error_fields_check',
     'error_review_outcome on a plain task must be refused';
  assert pg_temp.refused_by($s$update task set error_review_outcome = 'confirmed_error',
                    error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003',
                    error_review_decided_at = now()
     where id = '99999999-0000-0000-0000-000000000003'$s$) = 'task_error_fields_check',
     'a decision on a plain task must be refused';
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, error_type)
    values ('approval w/ type', 'done', '2026-10-08', 'approval_request',
            'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'other')$s$) = 'task_error_fields_check',
     'error_type on an approval request must be refused';
  -- Control: a plain task with none of the columns is accepted.
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, reviewer_id)
    values ('plain control', 'done', '2026-10-08', 'task',
            'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002',
            'aaaaaaaa-0000-0000-0000-000000000002')$s$) is null;
end $$;
\echo '6. non-error tasks refuse the columns ...... ok'

-- 7 ── foreign key ───────────────────────────────────────────────────────────
do $$ begin
  begin
    update task set error_review_outcome = 'confirmed_error',
                    error_review_decided_by = 'deadbeef-0000-0000-0000-000000000000',
                    error_review_decided_at = now()
     where id = '99999999-0000-0000-0000-000000000002';
    raise exception 'error_review_decided_by must reference user_profile';
  exception when foreign_key_violation then null; end;
end $$;
\echo '7. decided-by references user_profile ...... ok'

\echo 'ALL ERROR REVIEW PROOFS PASSED'
