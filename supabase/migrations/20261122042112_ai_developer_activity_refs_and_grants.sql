-- AI Developer: evidence links on every activity entry, and the PUBLIC/anon EXECUTE grants removed.
--
-- Two defects found in post-deployment acceptance of 20261122034532:
--
--  1. Nine of the seventeen live entries carried no evidence link. The triggers for `link` and `release` rows did pass
--     refs, but the MIGRATION'S BACKFILL passed '{}'::jsonb for its message, assessment and release loops, and the
--     message trigger passed '{}' as well. So the rows projected from existing history - exactly the ones a person
--     looks at first - had nothing to click.
--  2. Every browser-callable function kept PostgreSQL's default `GRANT EXECUTE TO PUBLIC`, which `anon` inherits. Each
--     one gates on ai_developer_is_admin() as its first statement, so an anonymous caller is refused with 42501 and
--     nothing leaked - but it contradicts the convention every other feature here follows, and the claim made in
--     CLAUDE.md that there was no anon grant was simply wrong.
--
-- Nothing else changes: no event_key is touched, no entry is added or removed, and no resident, lead, billing or other
-- CRM object is read or written. Autonomous dispatch and implementation stay off.

-- 1. One place that decides what an entry links to ---------------------------------------------------------------------
-- Used by the triggers for new entries AND by the backfill below for the existing ones, so the two can never drift.
--
-- It never guesses. A message carries no link_id in the schema (ai_developer_message has thread_id only), so a comment
-- URL is built ONLY when the thread has exactly ONE assignment carrying an issue number - then the issue the comment is
-- on is a fact. A thread with two issues yields no comment URL rather than a plausible wrong one: a link that opens the
-- wrong issue is worse than no link in an audit record. All three live threads have exactly one issue, so every existing
-- comment resolves; the ambiguous case is future-proofing, not a present gap.
create or replace function public.ai_dev_activity_refs_resolve(
  p_source text, p_event_key text, p_thread uuid, p_link uuid,
  p_assessment uuid, p_followup uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare l public.ai_developer_github_link%rowtype; v_out jsonb := '{}'::jsonb; v_comment text; v_commit text;
begin
  -- An administrator-recorded fact is never dressed in pipeline links: its evidence is the URL the administrator gave.
  if p_source = 'manual_admin' then return '{}'::jsonb; end if;

  if p_link is not null then
    select * into l from public.ai_developer_github_link where id = p_link;
  elsif p_assessment is not null then
    select gl.* into l from public.ai_developer_github_link gl
      join public.ai_developer_assessment a on a.link_id = gl.id where a.id = p_assessment;
  end if;

  -- No assignment of its own: use the thread's, but only when the thread has exactly one that carries an issue number.
  if l.id is null and p_thread is not null then
    select * into l from public.ai_developer_github_link gl
      where gl.thread_id = p_thread and gl.issue_number is not null
      and (select count(*) from public.ai_developer_github_link g2
             where g2.thread_id = p_thread and g2.issue_number is not null) = 1;
  end if;

  if l.id is not null then
    v_commit := nullif(left(coalesce(l.merge_sha, l.pr_head_sha, ''), 40), '');
    v_out := jsonb_strip_nulls(jsonb_build_object(
      'ticket_number', (select tk.ticket_number from public.ai_developer_thread th
                          join public.support_ticket tk on tk.id = th.ticket_id where th.id = l.thread_id),
      'issue_number', l.issue_number, 'issue_url', l.issue_url,
      'pr_number', l.pr_number, 'pr_url', l.pr_url,
      'commit', v_commit,
      'commit_url', case when v_commit is not null
                         then 'https://github.com/acts2man/facility-flow-desk/commit/' || v_commit end,
      'assignment', l.kind || ' #' || l.seq));

    -- A release entry's commit is the one the RELEASE EVENT recorded, not whatever the assignment happens to carry:
    -- the gate can block, merge and deploy different shas on one assignment. The event_key names the link and the
    -- phase, so the authoritative row is found rather than assumed, and its own sha overrides the link's.
    if p_source = 'release' then
      select nullif(left(coalesce(re.merge_sha, re.head_sha, ''), 40), '') into v_commit
        from public.ai_developer_release_event re
       where re.link_id = l.id
         and re.phase = split_part(p_event_key, ':', 3)
         and left(coalesce(re.merge_sha, re.head_sha, ''), 8) = split_part(p_event_key, ':', 4)
       order by re.created_at desc limit 1;
      if v_commit is not null then
        v_out := v_out || jsonb_build_object(
          'commit', v_commit,
          'commit_url', 'https://github.com/acts2man/facility-flow-desk/commit/' || v_commit);
      end if;
    end if;

    -- The agent's own comment, when the event_key names it and the issue is unambiguous.
    if p_source = 'message' and l.issue_url is not null then
      v_comment := substring(p_event_key from '^message:([0-9]+)$');
      if v_comment is not null then
        v_out := v_out || jsonb_build_object('comment_url', l.issue_url || '#issuecomment-' || v_comment);
      end if;
    end if;
  end if;

  if p_followup is not null then
    v_out := v_out || jsonb_build_object('followup_id', p_followup::text);
  end if;
  return v_out;
end $$;

-- 2. The recorder fills the gaps itself --------------------------------------------------------------------------------
-- Enriching at the single INSERT choke point means a future source cannot forget its links. A value the caller passed
-- WINS over a computed one (the object is merged computed-first), so an administrator's evidence_url is never replaced.
create or replace function public.ai_dev_activity_record(
  p_kind text, p_outcome text, p_summary text, p_source text, p_event_key text,
  p_occurred_at timestamptz, p_verified boolean default false,
  p_thread uuid default null, p_link uuid default null, p_assessment uuid default null,
  p_followup uuid default null, p_ticket uuid default null, p_refs jsonb default '{}'::jsonb,
  p_recorded_by uuid default null) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_when timestamptz := coalesce(p_occurred_at, now()); v_refs jsonb;
begin
  v_refs := public.ai_dev_activity_refs_resolve(p_source, p_event_key, p_thread, p_link, p_assessment, p_followup)
            || coalesce(p_refs, '{}'::jsonb);
  insert into public.ai_developer_activity
    (kind, outcome, summary, source, event_key, occurred_at, occurred_on, verified,
     thread_id, link_id, assessment_id, followup_id, ticket_id, refs, recorded_by)
  values (p_kind, p_outcome,
          left(btrim(public.ai_developer_redact(p_summary)), 400), p_source, p_event_key, v_when,
          (v_when at time zone 'America/Los_Angeles')::date, coalesce(p_verified, false),
          p_thread, p_link, p_assessment, p_followup, p_ticket, v_refs, p_recorded_by)
  on conflict (event_key) do nothing
  returning id into v_id;
  return v_id;
end $$;

-- 3. The message trigger now asks for its refs instead of passing nothing ----------------------------------------------
-- (the link and release triggers already passed refs; the assessment trigger passed only its assignment label, which
--  the recorder now merges on top of the full set, so its own value still wins)
create or replace function public.ai_dev_activity_from_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ticket uuid; v_kind text; v_outcome text; v_summary text;
begin
  if NEW.author_kind <> 'claude_code' or NEW.kind not in ('finding', 'question', 'plan', 'result', 'assessment') then return NEW; end if;
  select th.ticket_id into v_ticket from public.ai_developer_thread th where th.id = NEW.thread_id;
  -- 'assessment' is the agent's COMMENT. The structured row parsed out of it records itself through
  -- ai_developer_assessment with the classification and the recommendation, and both carry the same timestamp - so the
  -- comment gets its own kind. Otherwise one assessment would appear twice and the daily summary would count it twice.
  -- It is kept rather than suppressed: when ai_dev_assess_problem() REFUSES a malformed block there is no structured
  -- row, and the fact that the agent did answer must not vanish with it.
  v_kind := case NEW.kind when 'finding' then 'finding_posted' when 'question' then 'question_posted'
                          when 'plan' then 'plan_proposed' when 'assessment' then 'assessment_posted'
                          else 'status_changed' end;
  v_outcome := case NEW.kind when 'question' then 'pending' when 'result' then 'info' else 'success' end;
  v_summary := case NEW.kind
                 when 'finding' then 'Investigation findings posted'
                 when 'question' then 'The agent asked for missing information'
                 when 'plan' then 'A plan was posted for review'
                 when 'assessment' then 'The agent posted its assessment'
                 else 'The agent reported the result of its run' end;
  perform public.ai_dev_activity_record(v_kind, v_outcome, v_summary, 'message',
    'message:' || coalesce(NEW.github_comment_id::text, 'local:' || NEW.id::text), NEW.created_at, NEW.github_comment_id is not null,
    NEW.thread_id, null, null, null, v_ticket, '{}'::jsonb);
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_activity_from_message on public.ai_developer_message;
create trigger trg_ai_dev_activity_from_message after insert on public.ai_developer_message
  for each row execute function public.ai_dev_activity_from_message();

-- 4. The append-only rule, narrowed rather than loosened ---------------------------------------------------------------
-- The log must stay append-only: a feed that can be edited afterwards is worthless as an audit record. But the nine
-- existing rows need their refs filled, so the trigger now permits ONE thing - an UPDATE that changes `refs` and
-- NOTHING else, while the transaction-local flag below is set. Every other column, DELETE, and any UPDATE without the
-- flag are refused exactly as before. The flag is not a permission: `ai_developer_activity` has RLS on, no policy and
-- no grant to anon or authenticated, so a browser cannot issue an UPDATE to be let through in the first place.
create or replace function public.ai_dev_activity_immutable() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if TG_OP = 'UPDATE'
     and coalesce(current_setting('app.ai_dev_activity_refs_fill', true), '') = 'on'
     and NEW.id = OLD.id and NEW.kind = OLD.kind and NEW.outcome = OLD.outcome
     and NEW.summary = OLD.summary and NEW.source = OLD.source and NEW.event_key = OLD.event_key
     and NEW.occurred_at = OLD.occurred_at and NEW.occurred_on = OLD.occurred_on
     and NEW.verified = OLD.verified
     and NEW.thread_id is not distinct from OLD.thread_id
     and NEW.link_id is not distinct from OLD.link_id
     and NEW.assessment_id is not distinct from OLD.assessment_id
     and NEW.followup_id is not distinct from OLD.followup_id
     and NEW.ticket_id is not distinct from OLD.ticket_id
     and NEW.recorded_by is not distinct from OLD.recorded_by then
    return NEW;
  end if;
  raise exception 'the activity log is append-only' using errcode = '42501';
end $$;

-- 5. Fill the refs on the entries already recorded ---------------------------------------------------------------------
-- Idempotent: it merges computed keys UNDER whatever a row already holds, so running it again changes nothing and a row
-- that already carries evidence keeps it. No event_key, timestamp or summary is touched; no row is inserted or deleted.
do $$
declare v_filled integer := 0; v_before integer; v_after integer;
begin
  select count(*) into v_before from public.ai_developer_activity;

  set local app.ai_dev_activity_refs_fill = 'on';
  with computed as (
    select a.id,
           public.ai_dev_activity_refs_resolve(a.source, a.event_key, a.thread_id, a.link_id,
                                               a.assessment_id, a.followup_id) || a.refs as refs
    from public.ai_developer_activity a)
  update public.ai_developer_activity a
     set refs = c.refs
    from computed c
   where c.id = a.id and c.refs <> a.refs;
  get diagnostics v_filled = row_count;

  select count(*) into v_after from public.ai_developer_activity;
  if v_after <> v_before then
    raise exception 'the refs backfill changed the number of activity entries (% -> %)', v_before, v_after;
  end if;
  raise notice 'activity refs backfill: % entries enriched, % total entries unchanged', v_filled, v_after;
end $$;

-- 6. Remove the PUBLIC / anon EXECUTE grants ---------------------------------------------------------------------------
-- `authenticated` keeps EXECUTE (each function gates on ai_developer_is_admin() itself, which is what actually decides
-- access) and `service_role` keeps it for server-side work. PUBLIC and anon lose it, so an unauthenticated caller is
-- refused by the grant before the function body runs at all.
--
-- The signatures are looked up from the catalogue rather than written out: these functions have been re-signed once
-- already in this feature's history, and a hardcoded argument list that no longer matches would revoke nothing while
-- appearing to succeed. The count is asserted, so a rename cannot silently leave one function world-executable.
do $$
declare r record; v_names text[] := array[
  'ai_developer_activity_feed', 'ai_developer_activity_summary', 'ai_developer_activity_record_historical',
  'ai_developer_followup_list', 'ai_developer_followup_create', 'ai_developer_followup_resolve',
  'ai_developer_followup_reopen', 'ai_developer_followup_cancel', 'ai_developer_followup_wont_do',
  'ai_developer_followup_block', 'ai_developer_followup_handoff']; v_count integer := 0;
begin
  for r in select p.oid::regprocedure::text as sig
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any(v_names)
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
    v_count := v_count + 1;
  end loop;

  if v_count <> array_length(v_names, 1) then
    raise exception 'expected % browser-callable functions to harden, found %', array_length(v_names, 1), v_count;
  end if;

  -- Prove it took effect, in the same transaction that did it.
  for r in select p.oid::regprocedure::text as sig
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any(v_names)
              and (has_function_privilege('anon', p.oid, 'EXECUTE')
                   or not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    raise exception 'grant hardening did not hold for %', r.sig;
  end loop;
  raise notice 'hardened % browser-callable functions: anon and PUBLIC revoked, authenticated kept', v_count;
end $$;

-- The two internal helpers are never callable from a browser either.
do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('ai_dev_activity_record', 'ai_dev_activity_refs_resolve')
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    execute format('revoke all on function %s from authenticated', r.sig);
  end loop;
end $$;
