-- The agent can ask the reporter a question, and the answer restarts the work.
--
-- Owner, 2026-12-02: "I don't see the help and support number of tickets
-- decreasing. It should be responding to the individuals that are the users
-- that submitted the ticket ... If it's got questions, it should respond to the
-- user with those questions."
--
-- MEASURED ON LIVE, 2026-12-02. The agent has written 473 internal notes and
-- spoken to a reporter 3 times. 11 of the 15 open tickets have never had any
-- response at all (`first_response_at` is null). Five questions across four
-- tickets were written and never asked:
--
--   TKT-01030 Alyssa Kerswell   3 questions, 7 internal notes
--   TKT-01055 Alyssa Kerswell   1 question, 13 internal notes
--   TKT-01061 Nina Johnson      1 question, 15 internal notes
--   TKT-01065 Nina Johnson      1 question, 29 internal notes
--
-- The questions are good and already written for the reporter ("Which PNI
-- screen were you on: adding a new deposit, editing an existing deposit, or a
-- PNI purchase?"). Nothing could carry them out of the dashboard, so the
-- assessment stopped at `needs_info` and the reporter never learned a question
-- existed. That is why the count does not move.
--
-- WHY THIS WAS THE DESIGN. `ai_dev_mirror_to_ticket` turns every thread message
-- into an INTERNAL note, deliberately, and `ai_dev_archive_deployed_ticket`
-- sends the one and only public reply when a fix is merged and deployed. So the
-- pipeline had exactly one sentence it could ever say to a person, and only at
-- the very end. A question had nowhere to go.
--
-- WHAT THIS ADDS: one more thing it may say, and a way to hear the answer.
--
--   ai_dev_ask_reporter(thread, dry_run)  -- post the open questions as ONE
--                                            public reply and wait
--   trigger on the reporter's reply       -- record it, stop waiting, and queue
--                                            a reassessment so work resumes
--   ai_dev_reporter_questions_pending()   -- which tickets have unasked questions
--
-- The "exactly one public reply" rule is NOT broken. That rule is about the
-- terminal outcome reply, which is marked `ai_developer_outcome` and is still
-- sent once. A question is a different kind of message and carries
-- `ai_developer_question` instead, so asking does not consume the outcome reply
-- and a ticket can be asked, answered, then resolved.
--
-- The questions are sent VERBATIM. They were written for the reporter by the
-- assessment; rewriting them here would be a second author with no evidence.

alter table public.ai_developer_thread
  add column if not exists awaiting_reporter_since timestamptz;

comment on column public.ai_developer_thread.awaiting_reporter_since is
  'Set when the agent has asked the reporter a question and is waiting. Cleared by the reporter''s reply. While set, the thread is not an assessment candidate: it is waiting for a person, not stalled.';

-- ── Ask ────────────────────────────────────────────────────────────────────
create or replace function public.ai_dev_ask_reporter(
  p_thread_id uuid,
  p_dry_run boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.ai_developer_thread%rowtype;
  a public.ai_developer_assessment%rowtype;
  tk public.support_ticket%rowtype;
  v_body text;
  v_q text;
  v_i integer := 0;
  v_actor uuid;
  v_message_id uuid;
begin
  if public.ai_developer_is_admin() is not true
     and coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;

  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'no such thread' using errcode = 'P0001'; end if;
  if t.ticket_id is null then
    raise exception 'this thread has no ticket, so there is no reporter to ask' using errcode = 'P0001';
  end if;
  if t.awaiting_reporter_since is not null then
    return jsonb_build_object('asked', false, 'reason',
      'the reporter has already been asked and has not replied yet');
  end if;

  select * into a from public.ai_developer_assessment
   where thread_id = t.id order by revision desc limit 1;
  if not found then raise exception 'this thread has no assessment yet' using errcode = 'P0001'; end if;
  if cardinality(coalesce(a.questions, array[]::text[])) = 0 then
    return jsonb_build_object('asked', false, 'reason', 'the assessment has no open questions');
  end if;

  select * into tk from public.support_ticket where id = t.ticket_id for update;
  if not found then raise exception 'the ticket no longer exists' using errcode = 'P0001'; end if;
  if tk.archived_at is not null or coalesce(tk.status, 'open') not in ('open', 'in_progress') then
    return jsonb_build_object('asked', false, 'reason',
      'this ticket is already ' || coalesce(tk.status, 'archived') || '; nothing was sent');
  end if;

  -- Verbatim, numbered when there is more than one.
  v_body := 'Thanks for raising this. Before building anything I want to be sure I get it right, so I have '
         || case when cardinality(a.questions) = 1 then 'one question' else cardinality(a.questions) || ' questions' end
         || ':' || E'\n';
  foreach v_q in array a.questions loop
    v_i := v_i + 1;
    v_body := v_body || E'\n'
           || case when cardinality(a.questions) = 1 then '' else v_i || '. ' end
           || btrim(v_q);
  end loop;
  v_body := v_body || E'\n\n' || 'Just reply here and I will pick it straight back up.';

  if p_dry_run then
    return jsonb_build_object('asked', false, 'dry_run', true,
      'ticket_number', tk.ticket_number, 'reporter_name', tk.reporter_name,
      'question_count', cardinality(a.questions), 'body', v_body);
  end if;

  v_actor := public.effective_actor_uuid(auth.uid());

  insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
  values (tk.id, 'ai', 'AI Developer', 'message', v_body, false,
          jsonb_build_object('ai_developer_question', true, 'thread_id', t.id,
                             'assessment_revision', a.revision,
                             'question_count', cardinality(a.questions), 'asked_by', v_actor))
  returning id into v_message_id;

  update public.ai_developer_thread
     set awaiting_reporter_since = now(), updated_at = now()
   where id = t.id;

  update public.support_ticket
     set status = case when coalesce(status, 'open') = 'open' then 'in_progress' else status end,
         updated_at = now()
   where id = tk.id;

  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status',
          'Asked the reporter ' || cardinality(a.questions)
          || ' question(s) and waiting for a reply. Work resumes automatically when they answer.');

  return jsonb_build_object('asked', true, 'ticket_number', tk.ticket_number,
                            'ticket_message_id', v_message_id,
                            'question_count', cardinality(a.questions));
end;
$$;

revoke all on function public.ai_dev_ask_reporter(uuid, boolean) from public, anon;
grant execute on function public.ai_dev_ask_reporter(uuid, boolean) to authenticated, service_role;

-- ── Hear the answer ────────────────────────────────────────────────────────
-- The reporter replying is the signal to resume. Without this the question
-- would be as stuck as the silence it replaced.
create or replace function public.ai_dev_reporter_reply_resumes_work()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.ai_developer_thread%rowtype;
  a public.ai_developer_assessment%rowtype;
  v_link uuid;
begin
  -- Only a reply the reporter actually wrote, not our own messages or notes.
  if NEW.is_internal or coalesce(NEW.author_kind, '') <> 'user' then return NEW; end if;

  select * into t from public.ai_developer_thread
   where ticket_id = NEW.ticket_id and awaiting_reporter_since is not null
   order by created_at desc limit 1;
  if not found then return NEW; end if;

  update public.ai_developer_thread
     set awaiting_reporter_since = null, updated_at = now()
   where id = t.id;

  -- `ai_developer_message_author_kind_check` allows only owner / claude_code /
  -- system. 'system' is the accurate one here: the system is recording what the
  -- reporter said, and 'owner' would read as Troy having written it.
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status',
          'The reporter answered: ' || left(coalesce(NEW.body, ''), 3000));

  -- Queue a reassessment so the agent re-reads with the answer in hand. This is
  -- what `ai_dev_assess_candidates` looks for (an uncompleted reassessment
  -- row), so the existing dispatcher resumes the work with no new machinery.
  select * into a from public.ai_developer_assessment
   where thread_id = t.id order by revision desc limit 1;
  if found then
    select l.id into v_link from public.ai_developer_github_link l
     where l.thread_id = t.id and l.kind = 'assess' order by l.seq desc limit 1;
    if v_link is not null and t.created_by is not null
       and not exists (select 1 from public.ai_developer_reassessment r
                        where r.thread_id = t.id and r.completed_at is null) then
      insert into public.ai_developer_reassessment
        (thread_id, previous_link_id, previous_revision, previous_assessment,
         requested_by, reason, reconsider_assessment_protection)
      values (t.id, v_link, a.revision, to_jsonb(a), t.created_by,
              'The reporter answered the open question(s), so the assessment can be completed.', false);
    end if;
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_ai_dev_reporter_reply_resumes_work on public.ticket_message;
create trigger trg_ai_dev_reporter_reply_resumes_work
  after insert on public.ticket_message
  for each row execute function public.ai_dev_reporter_reply_resumes_work();

-- ── What is waiting to be asked ────────────────────────────────────────────
create or replace function public.ai_dev_reporter_questions_pending()
returns table (
  thread_id uuid,
  ticket_id uuid,
  ticket_number text,
  reporter_name text,
  subject text,
  recommendation text,
  question_count integer,
  internal_notes integer,
  assessed_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select t.id, tk.id, tk.ticket_number, tk.reporter_name, tk.subject,
         a.recommendation, cardinality(coalesce(a.questions, array[]::text[])),
         (select count(*)::int from public.ticket_message m where m.ticket_id = tk.id and m.is_internal),
         a.created_at
    from public.ai_developer_thread t
    join public.support_ticket tk on tk.id = t.ticket_id
    join public.ai_developer_assessment a on a.thread_id = t.id
     and a.revision = (select max(x.revision) from public.ai_developer_assessment x where x.thread_id = t.id)
   where (public.ai_developer_is_admin()
          or coalesce(auth.role(), '') = 'service_role'
          or session_user in ('postgres', 'supabase_admin'))
     and cardinality(coalesce(a.questions, array[]::text[])) > 0
     and t.awaiting_reporter_since is null
     and tk.archived_at is null
     and coalesce(tk.status, 'open') in ('open', 'in_progress')
     and not exists (
       select 1 from public.ticket_message m
        where m.ticket_id = tk.id and not m.is_internal and m.metadata ? 'ai_developer_question')
   order by a.created_at;
$$;

revoke all on function public.ai_dev_reporter_questions_pending() from public, anon;
grant execute on function public.ai_dev_reporter_questions_pending() to authenticated, service_role;
