-- Behaviour of public.ai_dev_my_open_question(). Throwaway cluster only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Two reporters, four tickets covering every branch.
insert into auth_session values (null);

do $$
declare
  r_alyssa uuid := '11111111-1111-1111-1111-111111111111';
  r_nina   uuid := '22222222-2222-2222-2222-222222222222';
  tk uuid; th uuid;
begin
  -- 1. ASKED and still waiting -> should be returned to Alyssa
  insert into public.support_ticket (ticket_number, subject, reporter_id, reporter_name, status)
  values ('TKT-01055', 'Deposit screen', r_alyssa, 'Alyssa Kerswell', 'in_progress') returning id into tk;
  insert into public.ai_developer_thread (ticket_id, awaiting_reporter_since) values (tk, now()) returning id into th;
  insert into public.ticket_message (ticket_id, author_kind, body, is_internal, metadata)
  values (tk, 'ai', 'Which PNI screen were you on?', false, '{"ai_developer_question":true}'::jsonb);

  -- 2. ASKED, and ALREADY ANSWERED -> must NOT be returned (flag stale on purpose)
  insert into public.support_ticket (ticket_number, subject, reporter_id, reporter_name, status)
  values ('TKT-01030', 'Letterhead', r_alyssa, 'Alyssa Kerswell', 'in_progress') returning id into tk;
  insert into public.ai_developer_thread (ticket_id, awaiting_reporter_since) values (tk, now()) returning id into th;
  insert into public.ticket_message (ticket_id, author_kind, body, is_internal, metadata, created_at)
  values (tk, 'ai', 'Have you tried Documents?', false, '{"ai_developer_question":true}'::jsonb, now() - interval '2 hours');
  insert into public.ticket_message (ticket_id, author_kind, body, is_internal, created_at)
  values (tk, 'user', 'Yes, it is not there.', false, now() - interval '1 hour');

  -- 3. NOT yet asked (internal note only) -> must NOT be returned
  insert into public.support_ticket (ticket_number, subject, reporter_id, reporter_name, status)
  values ('TKT-01061', '604 update', r_nina, 'Nina Johnson', 'in_progress') returning id into tk;
  insert into public.ai_developer_thread (ticket_id, awaiting_reporter_since) values (tk, null) returning id into th;
  insert into public.ticket_message (ticket_id, author_kind, body, is_internal, metadata)
  values (tk, 'ai', 'AI Developer: I have a question.', true, '{"ai_developer_question":true}'::jsonb);

  -- 4. ASKED and waiting, but the ticket is RESOLVED -> must NOT be returned
  insert into public.support_ticket (ticket_number, subject, reporter_id, reporter_name, status)
  values ('TKT-01065', 'Pearl fee', r_nina, 'Nina Johnson', 'resolved') returning id into tk;
  insert into public.ai_developer_thread (ticket_id, awaiting_reporter_since) values (tk, now()) returning id into th;
  insert into public.ticket_message (ticket_id, author_kind, body, is_internal, metadata)
  values (tk, 'ai', 'Who pays Pearl?', false, '{"ai_developer_question":true}'::jsonb);

  -- 5. ASKED and waiting, but ARCHIVED -> must NOT be returned
  insert into public.support_ticket (ticket_number, subject, reporter_id, reporter_name, status, archived_at)
  values ('TKT-00999', 'Old one', r_nina, 'Nina Johnson', 'open', now()) returning id into tk;
  insert into public.ai_developer_thread (ticket_id, awaiting_reporter_since) values (tk, now()) returning id into th;
  insert into public.ticket_message (ticket_id, author_kind, body, is_internal, metadata)
  values (tk, 'ai', 'Still relevant?', false, '{"ai_developer_question":true}'::jsonb);
end $$;

-- ── the checks ───────────────────────────────────────────────────────────────
do $$
declare n int; v record; r_alyssa uuid := '11111111-1111-1111-1111-111111111111';
        r_nina uuid := '22222222-2222-2222-2222-222222222222';
begin
  -- no session at all
  update auth_session set uid = null;
  select count(*) into n from public.ai_dev_my_open_question();
  if n <> 0 then raise exception 'FAIL: % rows with no session', n; end if;
  raise notice 'PASS: no session returns nothing';

  -- Alyssa sees exactly her one unanswered question
  update auth_session set uid = r_alyssa;
  select count(*) into n from public.ai_dev_my_open_question();
  if n <> 1 then raise exception 'FAIL: Alyssa got % rows, expected 1', n; end if;
  select * into v from public.ai_dev_my_open_question();
  if v.ticket_number <> 'TKT-01055' then raise exception 'FAIL: Alyssa got %', v.ticket_number; end if;
  if v.question <> 'Which PNI screen were you on?' then raise exception 'FAIL: wrong question text'; end if;
  raise notice 'PASS: the reporter sees exactly the question that was asked of them';
  raise notice 'PASS: an ANSWERED question is gone from the panel without anything remembering';

  -- Nina sees nothing: hers are not-yet-asked, resolved and archived
  update auth_session set uid = r_nina;
  select count(*) into n from public.ai_dev_my_open_question();
  if n <> 0 then raise exception 'FAIL: Nina got % rows, expected 0', n; end if;
  raise notice 'PASS: a question only WRITTEN (internal note) is never shown to the reporter';
  raise notice 'PASS: a resolved ticket is not prompted';
  raise notice 'PASS: an archived ticket is not prompted';

  -- a stranger sees nothing, even though rows exist
  update auth_session set uid = '33333333-3333-3333-3333-333333333333';
  select count(*) into n from public.ai_dev_my_open_question();
  if n <> 0 then raise exception 'FAIL: a stranger got % rows', n; end if;
  raise notice 'PASS: it is scoped to the caller - a stranger reads nothing';

  -- the function takes no argument, so nobody can ask about somebody else
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'ai_dev_my_open_question' and p.pronargs = 0;
  if n <> 1 then raise exception 'FAIL: expected one zero-argument function, got %', n; end if;
  raise notice 'PASS: no argument, so a caller cannot ask about another person';
end $$;

-- grants and definer
do $$
declare n int;
begin
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'ai_dev_my_open_question' and p.prosecdef;
  if n <> 1 then raise exception 'FAIL: not SECURITY DEFINER'; end if;
  raise notice 'PASS: SECURITY DEFINER';

  if has_function_privilege('anon', 'public.ai_dev_my_open_question()', 'execute')
    then raise exception 'FAIL: anon can execute it'; end if;
  raise notice 'PASS: anon cannot execute it';

  if not has_function_privilege('authenticated', 'public.ai_dev_my_open_question()', 'execute')
    then raise exception 'FAIL: authenticated cannot execute it'; end if;
  raise notice 'PASS: authenticated can execute it';

  if not has_function_privilege('service_role', 'public.ai_dev_my_open_question()', 'execute')
    then raise exception 'FAIL: service_role cannot execute it'; end if;
  raise notice 'PASS: service_role can execute it';
end $$;

-- it returns the question and NOTHING else about the engineering work
do $$
declare n int;
begin
  select count(*) into n from information_schema.routines r
    join information_schema.parameters p on p.specific_name = r.specific_name
   where r.routine_schema = 'public' and r.routine_name = 'ai_dev_my_open_question'
     and p.parameter_name in ('recommendation','protected_area','evidence','acceptance_criteria',
                              'module_id','internal_notes','questions','thread_id','link_id');
  if n <> 0 then raise exception 'FAIL: it returns % engineering column(s) it should not', n; end if;
  raise notice 'PASS: it returns the question text only - no assessment, evidence, module or thread id';
end $$;
