-- Behavioural proof of 20261116235043_possible_correction_confirm_flow,
-- against a real PostgreSQL server. Run with scripts/verify-task-sql.sh. NOT
-- part of `npm test`. Runs after 07_correction_fixture.sql.
--
-- People (fixture): ...01 Ava (no role row) = the REPORTER; ...02 Rey
-- (executive_director, no token) = the FIXER; ...03 Nina (executive_director
-- + the operations token from the seed) = Operations; ...14 Troy
-- (app_manager) = platform owner; ...21 inactive.
--
-- What it proves, in order:
--   1. existing rows: the new column is NULL everywhere and every row still
--      passes the re-stated checks;
--   2. only Operations / the platform owner may confirm or dismiss
--      (anonymous, a plain user and a non-token executive are refused);
--   3. confirm creates exactly one ordinary task for the fixer, sent and
--      reviewed by Operations, with nothing that points to or names the
--      reporter, and closes the report as confirmed with the link;
--   4. a second confirm (double click / second seat) is refused and still
--      exactly one correction task exists;
--   5. a failure part-way leaves nothing behind (bad attachment, the
--      report's own file, a raw file name, an inactive fixer, a missing due
--      date): report still open, no task, no timeline line;
--   6. "Not an error" closes the report, creates nothing, and its 'approved'
--      line is word-for-word the same as the confirmed one;
--   7. only open reports: a closed report cannot be confirmed or dismissed;
--   8. the constraints: the link needs a confirmed outcome, the fixer's task
--      can never point at a report, no other task type may carry the link;
--   9. the platform owner (app_manager) may confirm too.
\set ON_ERROR_STOP on
\pset pager off
set client_min_messages = warning;

create function pg_temp.act_as(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
                    case when p is null then '' else json_build_object('sub', p, 'role', 'authenticated')::text end,
                    false)::void
$$;

-- Runs a statement; returns NULL on success, else 'SQLSTATE[:hint]'.
create function pg_temp.fails(stmt text) returns text language plpgsql as $$
declare st text; h text;
begin
  execute stmt;
  return null;
exception when others then
  get stacked diagnostics st = returned_sqlstate, h = pg_exception_hint;
  return st || coalesce(':' || nullif(h, ''), '');
end $$;

create function pg_temp.refused_by(stmt text) returns text language plpgsql as $$
declare c text;
begin
  execute stmt;
  return null;
exception when check_violation then
  get stacked diagnostics c = constraint_name;
  return c;
end $$;

-- A neutral copy of a file, as the screen will make it.
create function pg_temp.copy_url(n int) returns text language sql as $$
  select 'https://x.supabase.co/storage/v1/object/public/care-home-files/0f0f0f0f-0000-4000-8000-00000000000'
         || n || '/1700000000-attachment-' || n || '.png'
$$;

-- 1 ── existing rows ─────────────────────────────────────────────────────────
do $$ begin
  assert (select count(*) from task where error_correction_task_id is not null) = 0,
         'no existing row may carry a correction link';
  update task set title = title;   -- every constraint is re-checked on every row
end $$;
\echo '1. existing rows untouched and valid ....... ok'

-- The report under test, filed by Ava, with a file she uploaded.
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, status,
                  resident_id, facility_id, error_what_wrong, error_type, error_made_by, attachments)
values ('cccccccc-0000-0000-0000-000000000001', 'payment on wrong invoice', 'done',
        (now() at time zone 'America/Los_Angeles')::date + 7, 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'pending',
        'dddddddd-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001',
        'Ava saw it on the ledger', 'wrong_account_or_invoice', 'aaaaaaaa-0000-0000-0000-000000000002',
        jsonb_build_array(jsonb_build_object(
          'name', 'ava-notes.png',
          'url', 'https://x.supabase.co/storage/v1/object/public/care-home-files/0a0a0a0a-0000-4000-8000-000000000001/1600000000-ava-notes.png',
          'uploaded_at', now(), 'uploaded_by', 'assignee@example.com')));

-- 2 ── the gate ──────────────────────────────────────────────────────────────
do $$
declare stmt text := $s$select public.confirm_possible_correction('cccccccc-0000-0000-0000-000000000001',
  'Fix it','d','done','aaaaaaaa-0000-0000-0000-000000000002',(now() at time zone 'America/Los_Angeles')::date + 3)$s$;
begin
  perform pg_temp.act_as(null);
  assert pg_temp.fails(stmt) = '42501', 'anonymous must be refused';
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
  assert pg_temp.fails(stmt) = '42501', 'the reporter (plain user) must be refused';
  assert pg_temp.fails($s$select public.decide_not_an_error('cccccccc-0000-0000-0000-000000000001')$s$) = '42501';
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000002');
  assert pg_temp.fails(stmt) = '42501', 'an executive WITHOUT the operations token is not a closer';
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003');
  assert public.can_close_error_found(), 'the operations token holder is a closer';
  assert (select status from task where id = 'cccccccc-0000-0000-0000-000000000001') = 'pending';
end $$;
\echo '2. only Operations / owner may decide ...... ok'

-- 5 ── a failure part-way leaves nothing behind (before the happy path) ─────
do $$
declare
  before_tasks int := (select count(*) from task);
  before_events int := (select count(*) from task_event);
  base text := $s$select public.confirm_possible_correction('cccccccc-0000-0000-0000-000000000001',
    'Fix it','d','done',%L,%s,'normal',%L::jsonb)$s$;
  due text := $s$(now() at time zone 'America/Los_Angeles')::date + 3$s$;
begin
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003');
  -- the report's own file
  assert pg_temp.fails(format(base, 'aaaaaaaa-0000-0000-0000-000000000002', due,
    jsonb_build_array(jsonb_build_object('name','Attachment 1.png','url',
      'https://x.supabase.co/storage/v1/object/public/care-home-files/0a0a0a0a-0000-4000-8000-000000000001/1600000000-ava-notes.png'))::text)) = '22023',
    'the report''s own file must be refused';
  -- a raw (identifying) file name
  assert pg_temp.fails(format(base, 'aaaaaaaa-0000-0000-0000-000000000002', due,
    jsonb_build_array(jsonb_build_object('name','ava-notes.png','url', pg_temp.copy_url(1)))::text)) = '22023',
    'a non-neutral name must be refused';
  -- a copy that kept the original file name in its path
  assert pg_temp.fails(format(base, 'aaaaaaaa-0000-0000-0000-000000000002', due,
    jsonb_build_array(jsonb_build_object('name','Attachment 1.png','url',
      'https://x.supabase.co/storage/v1/object/public/care-home-files/0f0f0f0f-0000-4000-8000-000000000001/1700000000-ava-notes.png'))::text)) = '22023',
    'a copy whose path keeps the original name must be refused';
  -- inactive fixer
  assert pg_temp.fails(format(base, 'aaaaaaaa-0000-0000-0000-000000000021', due, '[]')) = '22023',
    'an inactive fixer must be refused';
  -- no due date
  assert pg_temp.fails(format(base, 'aaaaaaaa-0000-0000-0000-000000000002', 'null', '[]')) = '22023',
    'a missing due date must be refused';
  -- unknown priority
  assert pg_temp.fails($s$select public.confirm_possible_correction('cccccccc-0000-0000-0000-000000000001',
    'Fix it','d','done','aaaaaaaa-0000-0000-0000-000000000002',current_date,'urgent')$s$) = '22023';

  assert (select count(*) from task) = before_tasks, 'no task may be left behind';
  assert (select count(*) from task_event) = before_events, 'no timeline line may be left behind';
  assert (select status from task where id = 'cccccccc-0000-0000-0000-000000000001') = 'pending',
         'the report must still be open';
  assert (select error_review_outcome is null and error_correction_task_id is null
            from task where id = 'cccccccc-0000-0000-0000-000000000001');
end $$;
\echo '5. a failure leaves nothing behind ......... ok'

-- 3 ── confirm: one task for the fixer, nothing about the reporter ──────────
create temp table corr as
select public.confirm_possible_correction(
  'cccccccc-0000-0000-0000-000000000001',
  '  Move the payment to the right invoice  ',
  'The September payment is on the wrong invoice.',
  'Payment moved and balance checked.',
  'aaaaaaaa-0000-0000-0000-000000000002',
  (now() at time zone 'America/Los_Angeles')::date + 3,
  'high',
  jsonb_build_array(
    jsonb_build_object('name','Attachment 1.png','url', pg_temp.copy_url(1),
                       'uploaded_by','assignee@example.com','uploaded_at','2020-01-01'))) as id
from (select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003')) s;

do $$
declare
  c task%rowtype;
  r task%rowtype;
  corr_id uuid := (select id from corr);
begin
  select * into c from task where id = corr_id;
  select * into r from task where id = 'cccccccc-0000-0000-0000-000000000001';

  -- the fixer's task
  assert c.task_type = 'task' and c.status = 'pending' and c.source = 'manual';
  assert c.assigned_to = 'aaaaaaaa-0000-0000-0000-000000000002', 'assigned to the fixer';
  assert c.assigned_by = 'aaaaaaaa-0000-0000-0000-000000000003', 'sent by Operations';
  assert c.reviewer_id = 'aaaaaaaa-0000-0000-0000-000000000003', 'reviewed by Operations';
  assert c.title = 'Move the payment to the right invoice', 'title trimmed';
  assert c.priority = 'high';
  assert c.source_entity_type = 'error_found_report' and c.source_entity_id is null,
         'no pointer back to the report';
  assert c.resident_id = 'dddddddd-0000-0000-0000-000000000001'
     and c.facility_id = 'eeeeeeee-0000-0000-0000-000000000001', 'resident and home copied';
  assert c.error_made_by is null and c.error_what_wrong is null and c.error_type is null
     and c.error_correction_task_id is null, 'nothing from the report beyond resident / home';
  assert jsonb_array_length(c.attachments) = 1;
  assert c.attachments -> 0 ->> 'uploaded_by' is null, 'uploaded_by stripped';
  assert (c.attachments -> 0 ->> 'uploaded_at')::timestamptz > now() - interval '1 minute', 'uploaded_at reset';
  assert c.attachments -> 0 ->> 'name' = 'Attachment 1.png';
  -- the reporter appears NOWHERE on the fixer's row
  assert row_to_json(c)::text not ilike '%aaaaaaaa-0000-0000-0000-000000000001%', 'reporter id on the task';
  assert row_to_json(c)::text not ilike '%assignee@example.com%', 'reporter email on the task';
  assert row_to_json(c)::text not ilike '%cccccccc-0000-0000-0000-000000000001%', 'report id on the task';
  -- who made the error (Rey, ...02) is not copied: the only ...02 on the row
  -- is the fixer's own assigned_to
  assert (select count(*) from jsonb_each_text(to_jsonb(c)) where value = 'aaaaaaaa-0000-0000-0000-000000000002') = 1;

  -- the report
  assert r.status = 'approved' and r.error_review_outcome = 'confirmed_error';
  assert r.error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003' and r.error_review_decided_at is not null;
  assert r.error_closed_by = 'aaaaaaaa-0000-0000-0000-000000000003' and r.closed_at is not null;
  assert r.error_correction_task_id = corr_id, 'the link lives on the report';

  -- timeline lines
  assert (select detail from task_event where task_id = r.id and event = 'approved') = 'error closed';
  assert (select detail from task_event where task_id = r.id and event = 'edited')
         = 'review outcome needs review → confirmed error · correction task created';
  assert (select count(*) from task_event where task_id = corr_id) = 1;
  assert (select actor_id = 'aaaaaaaa-0000-0000-0000-000000000003' and detail = 'correction needed · sent by Operations'
            from task_event where task_id = corr_id);
end $$;
\echo '3. confirm: one clean task, report closed .. ok'

-- 4 ── second confirm refused, still one task ───────────────────────────────
do $$ begin
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003');
  assert pg_temp.fails($s$select public.confirm_possible_correction('cccccccc-0000-0000-0000-000000000001',
    'again','d','done','aaaaaaaa-0000-0000-0000-000000000002',current_date)$s$) = 'P0001:already_decided';
  assert pg_temp.fails($s$select public.decide_not_an_error('cccccccc-0000-0000-0000-000000000001')$s$) = 'P0001:already_decided';
  assert (select count(*) from task where source_entity_type = 'error_found_report') = 1;
end $$;
\echo '4. second confirm refused, one task ......... ok'

-- 6 ── not an error ──────────────────────────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, status)
values ('cccccccc-0000-0000-0000-000000000002', 'false alarm', 'done',
        (now() at time zone 'America/Los_Angeles')::date + 7, 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'pending');
do $$
declare before_tasks int := (select count(*) from task);
begin
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003');
  perform public.decide_not_an_error('cccccccc-0000-0000-0000-000000000002');
  assert (select count(*) from task) = before_tasks, 'not an error creates nothing';
  assert (select status = 'approved' and error_review_outcome = 'not_an_error'
                 and error_review_decided_by = 'aaaaaaaa-0000-0000-0000-000000000003'
                 and error_closed_by = 'aaaaaaaa-0000-0000-0000-000000000003'
                 and error_correction_task_id is null
            from task where id = 'cccccccc-0000-0000-0000-000000000002');
  -- the reporter-visible closing line is identical for both outcomes
  assert (select detail from task_event where task_id = 'cccccccc-0000-0000-0000-000000000002' and event = 'approved')
       = (select detail from task_event where task_id = 'cccccccc-0000-0000-0000-000000000001' and event = 'approved');
  assert pg_temp.fails($s$select public.decide_not_an_error('cccccccc-0000-0000-0000-000000000002')$s$) = 'P0001:already_decided';
  assert pg_temp.fails($s$select public.confirm_possible_correction('cccccccc-0000-0000-0000-000000000002',
    'x','d','done','aaaaaaaa-0000-0000-0000-000000000002',current_date)$s$) = 'P0001:already_decided';
end $$;
\echo '6. not an error: closes, creates nothing ... ok'

-- 7 ── open reports only ─────────────────────────────────────────────────────
-- 88888888-...-0001 was closed by Operations in 05_error_made_by_behaviour.sql
-- (the old Close path); it stays on that path.
do $$ begin
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003');
  assert (select status from task where id = '88888888-0000-0000-0000-000000000001') = 'approved';
  assert pg_temp.fails($s$select public.confirm_possible_correction('88888888-0000-0000-0000-000000000001',
    'x','d','done','aaaaaaaa-0000-0000-0000-000000000002',current_date)$s$) = 'P0001:already_decided';
  assert pg_temp.fails($s$select public.decide_not_an_error('88888888-0000-0000-0000-000000000001')$s$) = 'P0001:already_decided';
  -- not a report at all
  assert pg_temp.fails($s$select public.decide_not_an_error('11111111-0000-0000-0000-000000000001')$s$) = 'P0001:already_decided';
end $$;
\echo '7. open reports only ....................... ok'

-- 8 ── constraints ───────────────────────────────────────────────────────────
do $$ begin
  assert pg_temp.refused_by($s$update task set error_review_outcome = null, error_review_decided_by = null,
      error_review_decided_at = null where id = 'cccccccc-0000-0000-0000-000000000001'$s$)
    = 'task_error_correction_link_check', 'the outcome cannot leave confirmed while a correction task exists';
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, source_entity_type, source_entity_id)
      values ('x','d',current_date,'task','error_found_report','cccccccc-0000-0000-0000-000000000001')$s$)
    = 'task_correction_no_report_pointer_check', 'the fixer''s task can never point at the report';
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, source_entity_type)
      values ('x','d',current_date,'approval_request','error_found_report')$s$)
    = 'task_correction_no_report_pointer_check', 'only an ordinary task can be a correction task';
  -- NULL must not slip through either check as "unknown".
  assert pg_temp.refused_by($s$insert into task (title, acceptance_criteria, due_date, task_type, source_entity_type)
      values ('x','d',current_date,null,'error_found_report')$s$)
    = 'task_correction_no_report_pointer_check', 'a correction task with no task_type must be refused';
  assert pg_temp.refused_by($s$update task set error_correction_task_id = (select id from corr)
      where id = '11111111-0000-0000-0000-000000000001'$s$)
    in ('task_error_fields_check', 'task_error_correction_link_check'), 'only a report may carry the link';
  begin
    update task set error_correction_task_id = (select id from corr)
     where id = 'cccccccc-0000-0000-0000-000000000002';
    raise exception 'two reports must not share one correction task';
  exception when unique_violation then null;
           when check_violation then null;  -- not_an_error also fails the link check
  end;
end $$;
\echo '8. constraints hold ......................... ok'

-- 9 ── the platform owner may confirm ───────────────────────────────────────
insert into task (id, title, acceptance_criteria, due_date, task_type, assigned_to, assigned_by, status)
values ('cccccccc-0000-0000-0000-000000000003', 'owner confirms', 'done',
        (now() at time zone 'America/Los_Angeles')::date + 7, 'error_found',
        'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'pending');
do $$
declare v uuid;
begin
  perform pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000014');
  assert public.can_close_error_found(), 'app_manager is a closer';
  v := public.confirm_possible_correction('cccccccc-0000-0000-0000-000000000003', 'Fix', null, 'done',
         'aaaaaaaa-0000-0000-0000-000000000001', (now() at time zone 'America/Los_Angeles')::date + 1);
  assert (select assigned_by = 'aaaaaaaa-0000-0000-0000-000000000014' and description is null
            from task where id = v);
end $$;
\echo '9. platform owner may confirm .............. ok'

select pg_temp.act_as(null);
\echo 'ALL CORRECTION FLOW PROOFS PASSED'
