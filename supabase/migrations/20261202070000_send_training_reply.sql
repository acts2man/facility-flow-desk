-- A ticket whose answer is an explanation can be finished.
--
-- THE DEFECT. `ai_dev_archive_deployed_ticket` is the ONLY path that resolves a
-- ticket and sends the reporter a reply, and its first statement is:
--
--     if not NEW.pr_merged or NEW.pr_number is null or NEW.merge_sha is null
--       then return NEW; end if;
--
-- So a ticket is only ever finished by a merged pull request. An assessment
-- whose recommendation is `training_reply` -- the system's own word for "the
-- answer is an explanation, no code change is needed" -- produces no pull
-- request, so it can NEVER be resolved and the reporter is NEVER told anything.
-- It parks at `reached = 3` in src/lib/aiDeveloperTicketProgress.js, which the
-- support screen renders as 40% and the label "Assessment returned - guidance to
-- send". The guidance is written. Nothing sends it.
--
-- Measured on live 2026-12-02, two tickets stranded this way:
--   TKT-01045 "Ernest Peppers (Nina)", assessed, open since 2026-10-07. Its own
--     single acceptance criterion is "Reporter receives a reply naming Edit
--     Invoice, Credit Memo / Adjust Invoice and New Invoice, with when each
--     fits". No reply was ever sent.
--   TKT-01067 "How to add new lead when they was once a resident", assessed,
--     whose assessment contains the exact click path the reporter needed.
-- It would have happened to every training_reply the system ever produced.
--
-- WHAT THIS ADDS. One function, the mirror image of the deployed-ticket path:
-- it sends ONE public reply and resolves the ticket, for the case where the
-- answer is words rather than a merge.
--
-- The "exactly one public reply ever" invariant is kept ACROSS BOTH PATHS,
-- because this reuses the same `metadata ? 'ai_developer_outcome'` marker that
-- `ai_dev_archive_deployed_ticket` tests. A ticket that was answered here and
-- later ships a fix gets no second reply, and vice versa.
--
-- NOT REDACTED, deliberately. `ai_developer_redact` exists because assessments
-- travel to GitHub, which is outside the CRM. This reply goes to the reporter
-- inside the CRM, where resident names are ordinary business content -- the
-- answer to TKT-01045 is about Ernest Peppers and has to be able to say so.
--
-- The reply text is a PARAMETER, never machine-assembled from the assessment's
-- field lists. Those fields are instructions ABOUT a reply ("The reply tells the
-- reporter the exact path: ..."), not a reply, and stitching them together would
-- send staff something that reads like a form. A caller that has not written a
-- reply gets a refusal, not a generated one.

create or replace function public.ai_dev_send_training_reply(
  p_thread_id uuid,
  p_reply_text text,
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
  v_text text;
  v_actor uuid;
  v_message_id uuid;
begin
  if public.ai_developer_is_admin() is not true
     and coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;

  v_text := btrim(coalesce(p_reply_text, ''));
  if length(v_text) not between 40 and 4000 then
    raise exception 'write the reply the reporter should receive (40 to 4000 characters); it is never generated from the assessment'
      using errcode = '22023';
  end if;

  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'no such thread' using errcode = 'P0001'; end if;
  if t.ticket_id is null then
    raise exception 'this thread is a direct assignment, not a support ticket, so there is no reporter to answer'
      using errcode = 'P0001';
  end if;

  select * into a from public.ai_developer_assessment
   where thread_id = t.id order by revision desc limit 1;
  if not found then
    raise exception 'this thread has no assessment yet' using errcode = 'P0001';
  end if;
  -- Only for the case this exists to serve. A ticket that wants code is
  -- finished by shipping the code, not by explaining it away.
  if a.recommendation <> 'training_reply' then
    raise exception 'the assessment recommends % , not training_reply; finish that work instead of answering it', a.recommendation
      using errcode = 'P0001';
  end if;

  select * into tk from public.support_ticket where id = t.ticket_id for update;
  if not found then raise exception 'the ticket no longer exists' using errcode = 'P0001'; end if;
  if tk.archived_at is not null or tk.status not in ('open', 'in_progress') then
    return jsonb_build_object('sent', false, 'reason',
      'this ticket is already ' || coalesce(tk.status, 'archived') || '; nothing was sent');
  end if;

  -- One public reply per ticket, across this path AND the deployed-fix path.
  if exists (
    select 1 from public.ticket_message m
     where m.ticket_id = tk.id and not m.is_internal and m.metadata ? 'ai_developer_outcome'
  ) then
    return jsonb_build_object('sent', false, 'reason',
      'the reporter has already had a reply on this ticket; nothing was sent');
  end if;

  if p_dry_run then
    return jsonb_build_object(
      'sent', false, 'dry_run', true,
      'ticket_number', tk.ticket_number,
      'reporter_name', tk.reporter_name,
      'subject', tk.subject,
      'would_resolve', true,
      'reply_text', v_text);
  end if;

  v_actor := public.effective_actor_uuid(auth.uid());

  insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
  values (tk.id, 'ai', 'AI Developer', 'resolution', v_text, false,
          jsonb_build_object('ai_developer_outcome', true, 'training_reply', true,
                             'thread_id', t.id, 'assessment_revision', a.revision,
                             'sent_by', v_actor))
  returning id into v_message_id;

  update public.support_ticket
     set status = 'resolved',
         resolved_at = coalesce(resolved_at, now()),
         archived_at = now(),
         resolution_summary = coalesce(nullif(resolution_summary, ''),
           'Answered by the AI Developer: the CRM already supports what was asked, so guidance was sent and no code change was needed.'),
         updated_at = now()
   where id = tk.id;

  -- Goes on the thread, and the existing ai_dev_mirror_to_ticket trigger turns
  -- it into an INTERNAL note. Deliberately a 'status' message: the public reply
  -- above is the one thing the reporter sees.
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status',
          'Guidance sent to the reporter and the ticket resolved. The assessment recommended training_reply, so there was no code change to ship.');

  -- 'closed' is the terminal value ai_developer_thread_engineering_status_check
  -- allows (discussing / needs_clarification / assessed / plan_proposed /
  -- plan_approved / in_progress / pr_open / closed). There is no 'resolved'.
  update public.ai_developer_thread
     set engineering_status = 'closed', updated_at = now()
   where id = t.id;

  return jsonb_build_object('sent', true, 'ticket_number', tk.ticket_number,
                            'ticket_message_id', v_message_id, 'actor', v_actor);
end;
$$;

revoke all on function public.ai_dev_send_training_reply(uuid, text, boolean) from public, anon;
grant execute on function public.ai_dev_send_training_reply(uuid, text, boolean) to authenticated, service_role;

-- Which tickets are waiting on an answer that nobody can currently send.
create or replace function public.ai_dev_training_replies_pending()
returns table (
  thread_id uuid,
  ticket_id uuid,
  ticket_number text,
  subject text,
  reporter_name text,
  assessed_at timestamptz,
  assessment_summary text
)
language sql
stable
security definer
set search_path = public
as $$
  select t.id, tk.id, tk.ticket_number, tk.subject, tk.reporter_name, a.created_at, a.summary
    from public.ai_developer_thread t
    join public.support_ticket tk on tk.id = t.ticket_id
    join public.ai_developer_assessment a on a.thread_id = t.id
     and a.revision = (select max(x.revision) from public.ai_developer_assessment x where x.thread_id = t.id)
   -- The SAME gate the send function applies. They differed in the first
   -- draft: this one asked only ai_developer_is_admin(), so a server-side
   -- caller could SEND a reply but could never SEE which tickets needed one.
   -- The live proof caught it (the list came back empty).
   where (public.ai_developer_is_admin()
          or coalesce(auth.role(), '') = 'service_role'
          or session_user in ('postgres', 'supabase_admin'))
     and a.recommendation = 'training_reply'
     and tk.archived_at is null
     and tk.status in ('open', 'in_progress')
     and not exists (
       select 1 from public.ticket_message m
        where m.ticket_id = tk.id and not m.is_internal and m.metadata ? 'ai_developer_outcome')
   order by a.created_at;
$$;

revoke all on function public.ai_dev_training_replies_pending() from public, anon;
grant execute on function public.ai_dev_training_replies_pending() to authenticated, service_role;
