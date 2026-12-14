-- The reporter is TOLD there is a question, where they actually are.
--
-- Owner, 2026-12-02: "there should be a way where the user can interact in real
-- time with the AI developer and have its questions answered".
--
-- MEASURED ON LIVE, 2026-12-02 19:59 UTC. #1356 (20261202100000) built the
-- whole loop and it works: `ai_dev_ask_reporter` posts the question onto the
-- ticket as a message the reporter can see, and ANY non-internal reply the
-- reporter writes fires `trg_ai_dev_reporter_reply_resumes_work`, which clears
-- `awaiting_reporter_since`, records the answer on the thread and queues a
-- reassessment the existing dispatcher picks up. No new machinery is needed for
-- any of that.
--
-- It asked four people on 2026-12-01 20:57 PT:
--
--   TKT-01030  TKT-01055  TKT-01061  TKT-01065
--
-- Twenty-four hours later: ZERO replies. Two threads still sit at
-- `needs_clarification`, two at `assessed`, no reassessment queued on any of
-- them, and the work has not moved.
--
-- The loop is not broken. Nobody was told. A question posted onto a support
-- ticket is only seen by someone who opens /support, finds their own ticket and
-- reads the thread — and nothing anywhere in the CRM says there is something to
-- read. The reporters are caregivers and coordinators who open the CRM to do
-- their job, not to check a ticket from yesterday.
--
-- WHAT THIS ADDS: one read, so the hovering assistant on EVERY page can say
-- "the AI developer has a question about TKT-01055" and take the answer there.
-- The answer is written with the ordinary `postReply` path, so the existing
-- trigger resumes the work exactly as it does today.
--
-- WHAT THIS DOES NOT ADD: no new table, no new column, no trigger, no cron job,
-- no edge function, no second way to write a ticket message, and no change to
-- `ai_dev_ask_reporter`, to the resume trigger, or to any switch. The agent
-- still only ever asks a question that `ai_dev_ask_reporter` chose to ask.

-- `ai_dev_reporter_questions_pending()` already exists and is the ADMINISTRATOR's
-- view of questions that have been written but NOT yet asked. This is the
-- opposite and much narrower: questions that HAVE been asked, belonging to the
-- caller's own tickets, that the caller has not answered yet.
--
-- SECURITY DEFINER because it reads `ai_developer_thread` and
-- `ai_developer_assessment`, which carry no policy and no grant for
-- `authenticated` - a reporter must never read either table directly. The only
-- row it will ever return is one whose `support_ticket.reporter_id` is the
-- caller's REAL `auth.uid()`; there is no argument, so a caller cannot ask
-- about anybody else, and `effective_actor_uuid()` is deliberately NOT used
-- (that mapping is for recording who did something, never for deciding what
-- somebody may see - a "view as" session must not read the other person's
-- tickets).
--
-- It returns the QUESTION TEXT ONLY: the agent's own words, already written for
-- this reporter and already visible to them on their own ticket. It returns no
-- internal note, no finding, no plan, no evidence path, no module name and no
-- assessment field, so nothing an administrator can see becomes readable by a
-- caregiver through this door.
create or replace function public.ai_dev_my_open_question()
returns table (
  ticket_id uuid,
  ticket_number text,
  subject text,
  question text,
  asked_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select tk.id, tk.ticket_number, tk.subject, q.body, q.created_at
    from public.support_ticket tk
    join public.ai_developer_thread t on t.ticket_id = tk.id
    -- The question the agent actually sent, not one it merely wrote down.
    join lateral (
      select m.body, m.created_at
        from public.ticket_message m
       where m.ticket_id = tk.id
         and not m.is_internal
         and m.metadata ? 'ai_developer_question'
       order by m.created_at desc
       limit 1
    ) q on true
   where auth.uid() is not null
     and tk.reporter_id = auth.uid()
     -- The thread is still waiting on this person. Cleared by the resume
     -- trigger the moment they reply, so an answered question disappears from
     -- the panel without anything else having to remember.
     and t.awaiting_reporter_since is not null
     and tk.archived_at is null
     and coalesce(tk.status, 'open') in ('open', 'in_progress')
     -- Belt and braces: if they have already said something since the question
     -- was asked, there is nothing to prompt for, whatever the flag says.
     and not exists (
       select 1 from public.ticket_message r
        where r.ticket_id = tk.id
          and not r.is_internal
          and coalesce(r.author_kind, '') = 'user'
          and r.created_at > q.created_at)
   order by q.created_at
   limit 5;
$$;

comment on function public.ai_dev_my_open_question() is
  'The caller''s own support tickets where the AI Developer has asked them a question and is still waiting. Reporter-scoped on the real auth.uid(); returns the question text only. Read by the hovering assistant panel so the reporter is told where they are, instead of having to open /support.';

revoke all on function public.ai_dev_my_open_question() from public, anon;
grant execute on function public.ai_dev_my_open_question() to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_dev_my_open_question() to service_role;
  end if;
end $$;
