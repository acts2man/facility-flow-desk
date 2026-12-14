-- The AI developer stops dead-ending in three places it could not get out of on its own.
--
-- MEASURED ON LIVE, 2026-12-14 (read-only):
--
-- 1. A RESIDENT'S NAME IN THE TICKET BLOCKS IT FOREVER. The assess dispatcher scans the redacted ticket text for resident
--    names and, on a hit, records `assess_blocked_at` and never retries. The database redactor masks emails, SSNs, phones and
--    long numbers but not names, so a ticket that mentions a resident can never be worked. TKT-01066 (Oct 30), TKT-01044
--    (Jul 30) and TKT-01057 (Sep 25) have sat blocked since Nov 24-30 with reason "... (resident_name)".
--    Owner decision 2026-12-14: let the agent work from a copy with resident names replaced by initials.
--
-- 2. QUESTIONS ARE WRITTEN BUT NEVER ASKED. `ai_dev_ask_reporter` (20261202100000) is called by nothing: no cron, no trigger,
--    no edge function. It was run by hand once, on Dec 1. Every question written since sits unseen: TKT-01080, 01082, 01083
--    (Nina Johnson) and TKT-01086 (Pio Ratu Vunimatana).
--
-- 3. A PULL REQUEST MERGED BY A PERSON NEVER CLOSES ITS TICKET. `ai_dev_archive_deployed_ticket` fires only when the release
--    gate itself records `release_state = 'deployed'` with a `merge_sha`. When the owner merges an agent PR by hand the webhook
--    records `pr_merged = true` but `release_state` stays 'blocked' and `merge_sha` stays null, so the ticket stays open and
--    the reporter is never told. TKT-01056 (#1371, merged Dec 3) and TKT-01085 (#1438, merged Dec 12) are live and still open.
--    A merge to main IS the release here (Netlify publishes on merge; migrations deploy on merge; CLAUDE.md section 0).
--
-- Touches no billing object: it reads `resident` names only, and writes only AI-developer tables, `support_ticket`
-- status/resolution and `ticket_message`.

-- ── 1. Resident names become initials before any text leaves the CRM ───────────────────────────────────────────────────────
-- Same matching rule as the dispatcher's scan (supabase/functions/_shared/githubHandoff.ts `sensitiveFindings`): the full
-- "first last" name, case-insensitive, where the characters between and around the words are anything that is not a letter,
-- digit, apostrophe or hyphen. A name the scan would count is a name this replaces, so the scan then finds nothing. A
-- possessive ("Maria Lopez's") is replaced too, though the scan would not count it.
create or replace function public.ai_developer_redact_resident_names(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_out text := coalesce(p_text, '');
  v_low text;
  n record;
begin
  if v_out = '' then return v_out; end if;
  v_low := lower(v_out);
  for n in
    select distinct btrim(r.first_name) as f, btrim(r.last_name) as l
      from public.resident r
     where r.first_name is not null and r.last_name is not null
       and length(btrim(r.first_name) || btrim(r.last_name)) >= 5
       and btrim(r.first_name) <> '' and btrim(r.last_name) <> ''
       and position(lower(btrim(r.last_name)) in v_low) > 0
       and position(lower(btrim(r.first_name)) in v_low) > 0
     order by 1, 2
  loop
    v_out := regexp_replace(
      v_out,
      '(^|[^[:alnum:]''-])'
        || regexp_replace(n.f, '([^[:alnum:][:space:]])', '\\\1', 'g')
        || '[^[:alnum:]''-]+'
        || regexp_replace(n.l, '([^[:alnum:][:space:]])', '\\\1', 'g')
        || '(?=$|[^[:alnum:]''-]|''s($|[^[:alnum:]]))',
      '\1' || upper(left(n.f, 1)) || '.' || upper(left(n.l, 1)) || '.',
      'gi');
  end loop;
  return v_out;
end $$;

revoke all on function public.ai_developer_redact_resident_names(text) from public, anon, authenticated;
grant execute on function public.ai_developer_redact_resident_names(text) to service_role;

-- Live's body (read from pg_proc 2026-12-14) with exactly ONE change: every place that redacted now also replaces resident
-- names with initials. The un-redacted path (p_redact = false, for administrators' own screens) is unchanged.
create or replace function public.ai_developer_thread_context_raw(p_thread_id uuid, p_redact boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  t public.ai_developer_thread%rowtype;
  tk public.support_ticket%rowtype;
  r boolean := p_redact;
begin
  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.ticket_id is null then
    -- a direct assignment from the administrator: the request text stands in for the ticket (same shape, so one bridge serves both sources)
    return jsonb_build_object('thread_id', t.id, 'redacted', r, 'ticket', jsonb_build_object(
      'ticket_number', null, 'category', t.module_id, 'status', t.engineering_status, 'priority', null, 'created_at', t.created_at,
      'subject', case when r then public.ai_developer_redact_resident_names(public.ai_developer_redact(t.title)) else t.title end,
      'description', case when r then public.ai_developer_redact_resident_names(public.ai_developer_redact(coalesce(t.request_text, ''))) else coalesce(t.request_text, '') end,
      'reporter_role', 'administrator', 'referrer_path', null), 'prior_triage', null, 'messages', '[]'::jsonb);
  end if;
  select * into tk from public.support_ticket where id = t.ticket_id;
  if not found then return jsonb_build_object('thread_id', t.id, 'ticket', null); end if;
  return jsonb_build_object(
    'thread_id', t.id,
    'redacted', r,
    'ticket', jsonb_build_object(
      'ticket_number', tk.ticket_number, 'category', tk.category, 'status', tk.status, 'priority', tk.priority, 'created_at', tk.created_at,
      'subject', case when r then public.ai_developer_redact_resident_names(public.ai_developer_redact(tk.subject)) else tk.subject end,
      'description', case when r then public.ai_developer_redact_resident_names(public.ai_developer_redact(tk.description)) else tk.description end,
      'reporter_role', tk.page_context->>'role', 'referrer_path', tk.page_context->>'referrerPath'),
    'prior_triage', null,
    'messages', coalesce((select jsonb_agg(m order by m.created_at) from (
        select tm.created_at, tm.author_kind, tm.kind, tm.is_internal,
               left(case when r then public.ai_developer_redact_resident_names(public.ai_developer_redact(tm.body)) else tm.body end, 2000) as body
          from public.ticket_message tm where tm.ticket_id = tk.id and tm.kind in ('message', 'internal_note')
            and not (tm.author_kind = 'ai' and tm.kind = 'internal_note')
         order by tm.created_at desc limit 40) m), '[]'::jsonb));
end $function$;

-- Same grants as before (20261130013000): server-side only.
revoke all on function public.ai_developer_thread_context_raw(uuid, boolean) from public, anon, authenticated;

-- Tickets blocked ONLY because they named a resident can now be sent as initials, so the block is lifted. A block for any
-- other kind of finding (email, phone, record id, ...) is left exactly as it is.
with lifted as (
  update public.ai_developer_thread
     set assess_blocked_at = null, assess_blocked_reason = null, updated_at = now()
   where assess_blocked_at is not null
     and assess_blocked_reason like '% (resident_name)'
  returning id
)
insert into public.ai_developer_message (thread_id, author_kind, kind, body)
select id, 'system', 'status',
       'The privacy block on this ticket was lifted: resident names are now replaced by initials before anything leaves the CRM, so it can be assessed again.'
  from lifted;

-- ── 2. Questions are asked as soon as they are written ─────────────────────────────────────────────────────────────────────
-- Asks every open ticket whose LATEST assessment has questions that were never put to the reporter, using the existing
-- `ai_dev_ask_reporter` (one public reply, verbatim questions, waits for the answer). A second round of questions after a
-- reassessment is asked too: "already asked" is judged per assessment revision, not per ticket.
--
-- A reporter whose login is no longer active cannot answer. Instead of asking into the void, the ticket gets ONE internal
-- note naming that, so a person can take it over. Nothing is assigned automatically.
create or replace function public.ai_dev_ask_reporters_sweep(p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c record;
  v_asked jsonb := '[]'::jsonb;
  v_gone jsonb := '[]'::jsonb;
  v_r jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin')
     and public.ai_developer_is_admin() is not true then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;

  for c in
    select t.id as thread_id, tk.id as ticket_id, tk.ticket_number, coalesce(up.is_active, false) as reporter_active
      from public.ai_developer_thread t
      join public.support_ticket tk on tk.id = t.ticket_id
      left join public.user_profile up on up.id = tk.reporter_id
      join lateral (select a.* from public.ai_developer_assessment a where a.thread_id = t.id
                     order by a.revision desc limit 1) a on true
     where cardinality(coalesce(a.questions, array[]::text[])) > 0
       and t.awaiting_reporter_since is null
       and tk.archived_at is null
       and coalesce(tk.status, 'open') in ('open', 'in_progress')
       -- give a just-written assessment a few minutes to settle
       and a.updated_at < now() - interval '10 minutes'
       -- not already asked for this revision
       and not exists (select 1 from public.ticket_message m
                        where m.ticket_id = tk.id and not m.is_internal and m.metadata ? 'ai_developer_question'
                          and (m.metadata->>'assessment_revision')::int >= a.revision)
       -- the reporter has not written since this assessment (their reply already queued a reassessment)
       and not exists (select 1 from public.ticket_message m
                        where m.ticket_id = tk.id and not m.is_internal and coalesce(m.author_kind, '') = 'user'
                          and m.created_at > a.updated_at)
     order by a.updated_at
     limit 25
  loop
    if c.reporter_active then
      if p_dry_run then
        v_asked := v_asked || jsonb_build_array(c.ticket_number);
      else
        v_r := public.ai_dev_ask_reporter(c.thread_id, false);
        if coalesce((v_r->>'asked')::boolean, false) then v_asked := v_asked || jsonb_build_array(c.ticket_number); end if;
      end if;
    elsif not exists (select 1 from public.ticket_message m where m.ticket_id = c.ticket_id and m.metadata ? 'ai_developer_reporter_gone') then
      v_gone := v_gone || jsonb_build_array(c.ticket_number);
      if not p_dry_run then
        insert into public.ticket_message (ticket_id, author_kind, kind, is_internal, body, metadata)
        values (c.ticket_id, 'system', 'internal_note', true,
                'Needs a new owner: the AI developer has a question for the person who filed this ticket, but their login is no longer active, so they cannot answer. Someone who knows the request should answer the question or close the ticket.',
                jsonb_build_object('ai_developer_reporter_gone', true, 'thread_id', c.thread_id));
      end if;
    end if;
  end loop;

  return jsonb_build_object('dry_run', p_dry_run, 'asked', v_asked, 'reporter_gone', v_gone);
end $$;

revoke all on function public.ai_dev_ask_reporters_sweep(boolean) from public, anon;
grant execute on function public.ai_dev_ask_reporters_sweep(boolean) to authenticated, service_role;

-- Registered ACTIVE: the owner's standing instruction is that the pipeline must not sit waiting on something nobody will do.
-- It calls SQL directly, so no edge function has to be deployed by hand.
-- To stop it:
--   select cron.alter_job((select jobid from cron.job where jobname = 'ai-dev-ask-reporters'), active := false);
do $$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here - ai-dev-ask-reporters not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'ai-dev-ask-reporters') then
    return;
  end if;
  perform cron.schedule('ai-dev-ask-reporters', '7,17,27,37,47,57 * * * *',
    $job$select public.ai_dev_ask_reporters_sweep(false);$job$);
end $$;

-- ── 3. A merged pull request closes its ticket, whoever pressed merge ─────────────────────────────────────────────────────
-- The same closing step `ai_dev_archive_deployed_ticket` performs, keyed on the merge itself. If the release gate later also
-- records 'deployed', that trigger finds the ticket already resolved and does nothing, so the reporter hears once.
create or replace function public.ai_dev_close_merged_ticket(p_thread_id uuid, p_pr_number integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ticket_uuid uuid;
  reporter_reply boolean;
begin
  if p_thread_id is null or p_pr_number is null then return false; end if;
  select t.ticket_id into ticket_uuid from public.ai_developer_thread t where t.id = p_thread_id;
  if ticket_uuid is null then return false; end if;

  update public.support_ticket
     set status = 'resolved', archived_at = now(), resolved_at = coalesce(resolved_at, now()),
         resolution_summary = coalesce(nullif(resolution_summary, ''), 'The AI Developer''s fix (PR #' || p_pr_number || ') was merged to main and is live.')
   where id = ticket_uuid and status in ('open', 'in_progress') and archived_at is null;
  if not found then return false; end if;

  select report_to_reporter into reporter_reply from public.ai_developer_github_config where id;
  if reporter_reply and not exists (
    select 1 from public.ticket_message m where m.ticket_id = ticket_uuid and not m.is_internal
      and m.metadata ? 'ai_developer_outcome'
  ) then
    insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
    values (ticket_uuid, 'ai', 'AI Developer', 'message',
            'The fix for this ticket is now live. If you still see the issue, please reply so we can look again.',
            false, jsonb_build_object('ai_developer_outcome', true, 'thread_id', p_thread_id, 'pr_number', p_pr_number));
  end if;
  return true;
end $$;

revoke all on function public.ai_dev_close_merged_ticket(uuid, integer) from public, anon, authenticated;

create or replace function public.ai_dev_close_ticket_on_merge()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.ai_dev_close_merged_ticket(new.thread_id, new.pr_number);
  return new;
end $$;

revoke all on function public.ai_dev_close_ticket_on_merge() from public, anon, authenticated;

drop trigger if exists ai_dev_close_ticket_on_merge on public.ai_developer_github_link;
create trigger ai_dev_close_ticket_on_merge
  after update of pr_merged on public.ai_developer_github_link
  for each row
  when (old.pr_merged is distinct from true and new.pr_merged = true and new.pr_number is not null)
  execute function public.ai_dev_close_ticket_on_merge();

-- The merges that already happened (on 2026-12-14: TKT-01056 via #1371, TKT-01085 via #1438): the same step, once.
select public.ai_dev_close_merged_ticket(gl.thread_id, gl.pr_number)
  from public.ai_developer_github_link gl
  join public.ai_developer_thread t on t.id = gl.thread_id
  join public.support_ticket tk on tk.id = t.ticket_id
 where gl.pr_merged and gl.pr_number is not null
   and tk.status in ('open', 'in_progress') and tk.archived_at is null;
