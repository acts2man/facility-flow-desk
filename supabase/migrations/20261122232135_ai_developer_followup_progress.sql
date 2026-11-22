-- AI Developer: recording PROGRESS on a follow-up that is still open.
--
-- THE GAP. The follow-up API could create, dispatch, block, cancel, wont-do and resolve - and nothing else. There was no
-- way to say "here is what I did, here is what I found, here is the pull request, the tests passed, it is deployed" while
-- the work remained open. In practice that meant an engineering cycle could be performed and leave NO trace against the
-- follow-up it belonged to; the only writable statuses misrepresented the situation (`blocked` says the work is stuck,
-- which is not the same as in progress). It bit twice in two days: the #1081 workflow fix and the TKT-01067 conversion
-- fix were both completed with the follow-up unable to record a word of it.
--
-- WHAT THIS ADDS, and what it deliberately does NOT.
--   * It does NOT create a second log. Every progress entry records ONE entry in `ai_developer_activity` through the
--     existing recorder, with a deterministic event_key, so the authoritative feed stays the single account of what
--     happened and a replay cannot duplicate it.
--   * It separates WORK DONE from WORK VERIFIED IN PRODUCTION. That distinction is the whole point of the follow-up
--     system: a merged pull request and a passing suite are not a working feature, and nothing here lets them pretend to
--     be. `work_state` is recorded per entry, and resolution now REQUIRES the acceptance criteria to be verified.
--   * Acceptance criteria stop being prose. They become rows that each carry their own state and evidence, seeded from
--     the text already on the follow-up, so "keep it open until the criteria are satisfied" is ENFORCED rather than
--     remembered.
--   * Progress is append-only. An entry cannot be edited or deleted, so the history cannot be tidied up afterwards.

-- 0. The authoritative log learns one new kind ------------------------------------------------------------------------
-- Progress is recorded in `ai_developer_activity`, not in a parallel log, so its CHECK has to allow the kind. The
-- client's label map is extended in the same pull request; aiDeveloperActivity.test.js fails if the two drift.
alter table public.ai_developer_activity drop constraint if exists ai_developer_activity_kind_check;
alter table public.ai_developer_activity add constraint ai_developer_activity_kind_check check (kind in (
  'assignment_sent', 'assessment_recorded', 'assessment_posted', 'finding_posted', 'question_posted', 'plan_proposed',
  'protected_review', 'status_changed', 'tests_result', 'policy_result', 'pr_opened', 'pr_ready',
  'pr_merged', 'release_blocked', 'deploy_verified', 'deploy_failed', 'health_failed',
  'followup_created', 'followup_dispatched', 'followup_resolved', 'followup_cancelled',
  'followup_escalated', 'followup_progress', 'historical_note'));

-- 1. `thread_id` becomes nullable -------------------------------------------------------------------------------------
-- A follow-up required an ai_developer_thread, i.e. a support ticket that went through the pipeline. So the AI Developer
-- could not open a follow-up for its OWN engineering work (the workflow defect of #1081 had no ticket and therefore could
-- not be tracked at all - it had to live in a GitHub issue instead). The fingerprint index is rebuilt to treat a
-- thread-less follow-up as its own scope, so de-duplication still holds in both cases.
alter table public.ai_developer_followup alter column thread_id drop not null;

drop index if exists ai_developer_followup_one_active_per_problem;
-- One ACTIVE follow-up per problem per thread, and - separately - one per problem among the thread-less ones. Two
-- partial indexes rather than one over `coalesce(thread_id, ...)`, so the intent is readable and NULL is never a value.
create unique index if not exists ai_developer_followup_one_active_per_problem
  on public.ai_developer_followup (thread_id, fingerprint)
  where thread_id is not null and status in ('open', 'dispatched', 'in_progress', 'blocked');
create unique index if not exists ai_developer_followup_one_active_standalone
  on public.ai_developer_followup (fingerprint)
  where thread_id is null and status in ('open', 'dispatched', 'in_progress', 'blocked');

-- 1b. The writer accepts a thread-less follow-up ------------------------------------------------------------------------
-- `ai_dev_followup_write` looked the thread up and raised 'unknown thread' when it was absent, so nullable alone was not
-- enough. Replaced here with the SAME body except that a NULL thread is allowed and the idempotency lookup matches on
-- the right scope. Everything else - the fingerprint, the transaction-local write flag, the actor - is unchanged.
create or replace function public.ai_dev_followup_write(
  p_thread uuid, p_title text, p_problem text, p_expected text, p_next_action text,
  p_priority text default 'medium', p_modules text[] default '{}', p_dependencies text[] default '{}',
  p_acceptance text[] default '{}', p_evidence text[] default '{}', p_protected boolean default false,
  p_protected_reason text default null, p_origin_link uuid default null, p_assessment uuid default null,
  p_actor uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.ai_developer_thread%rowtype; v_fp text; v_id uuid;
begin
  -- A thread is now OPTIONAL. When one is named it must exist (an unknown id is still a mistake, not a standalone item);
  -- when it is absent this is the AI Developer's own engineering work, which has no support ticket behind it.
  if p_thread is not null then
    select * into t from public.ai_developer_thread where id = p_thread;
    if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  end if;

  v_fp := public.ai_dev_followup_fingerprint(p_title);
  if p_thread is not null then
    select id into v_id from public.ai_developer_followup
     where thread_id = p_thread and fingerprint = v_fp and status in ('open', 'dispatched', 'in_progress', 'blocked');
  else
    select id into v_id from public.ai_developer_followup
     where thread_id is null and fingerprint = v_fp and status in ('open', 'dispatched', 'in_progress', 'blocked');
  end if;
  if v_id is not null then return v_id; end if;   -- already tracked: the idempotent path

  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  insert into public.ai_developer_followup (thread_id, ticket_id, origin_link_id, assessment_id, title, problem,
    expected_outcome, priority, modules, dependencies, acceptance_criteria, evidence, protected_area, protected_reason,
    next_action, fingerprint, created_by)
  values (p_thread, t.ticket_id, p_origin_link, p_assessment, btrim(p_title), btrim(p_problem), btrim(p_expected),
          coalesce(p_priority, 'medium'), coalesce(p_modules, '{}'), coalesce(p_dependencies, '{}'),
          coalesce(p_acceptance, '{}'), coalesce(p_evidence, '{}'), coalesce(p_protected, false),
          p_protected_reason, btrim(p_next_action), v_fp, coalesce(p_actor, public.effective_actor_uuid()))
  returning id into v_id;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);
  return v_id;
end $$;
revoke all on function public.ai_dev_followup_write(uuid, text, text, text, text, text, text[], text[], text[], text[], boolean, text, uuid, uuid, uuid) from public, anon, authenticated;

-- 2. Acceptance criteria as rows that carry their own state ------------------------------------------------------------
create table if not exists public.ai_developer_followup_criterion (
  id            uuid primary key default gen_random_uuid(),
  followup_id   uuid not null references public.ai_developer_followup(id) on delete cascade,
  idx           integer not null check (idx >= 1),
  criterion     text not null check (length(btrim(criterion)) between 5 and 500),
  -- open             : not done
  -- met_unverified   : the work is done and tested, but nobody has seen it working in production
  -- verified_in_production : seen working in production, with evidence
  state         text not null default 'open'
                  check (state in ('open', 'met_unverified', 'verified_in_production')),
  evidence_url  text check (evidence_url is null or evidence_url ~ '^https://'),
  note          text check (note is null or length(btrim(note)) between 3 and 1000),
  updated_at    timestamptz not null default now(),
  updated_by    uuid,
  unique (followup_id, idx));

alter table public.ai_developer_followup_criterion enable row level security;
revoke all on public.ai_developer_followup_criterion from anon, authenticated;

-- 3. The progress history ----------------------------------------------------------------------------------------------
create table if not exists public.ai_developer_followup_progress (
  id            bigint generated always as identity primary key,
  followup_id   uuid not null references public.ai_developer_followup(id) on delete cascade,
  seq           integer not null check (seq >= 1),
  kind          text not null check (kind in
                  ('action', 'finding', 'blocker', 'dependency', 'test_result', 'deployment', 'verification', 'note')),
  -- Whether this entry describes work DONE or work SEEN WORKING IN PRODUCTION. `n/a` is for findings, blockers and
  -- dependencies, which are observations rather than work.
  work_state    text not null default 'n_a' check (work_state in ('n_a', 'completed', 'verified_in_production')),
  summary       text not null check (length(btrim(summary)) between 5 and 400),
  detail        text check (detail is null or length(btrim(detail)) <= 4000),
  -- Where the evidence is: issues, pull requests, commits, test runs, deployments. Keys are free, values are checked.
  refs          jsonb not null default '{}'::jsonb check (jsonb_typeof(refs) = 'object' and length(refs::text) <= 4000),
  recorded_at   timestamptz not null default now(),
  recorded_by   uuid,
  unique (followup_id, seq));

create index if not exists ai_developer_followup_progress_followup_idx
  on public.ai_developer_followup_progress (followup_id, seq desc);

alter table public.ai_developer_followup_progress enable row level security;
revoke all on public.ai_developer_followup_progress from anon, authenticated;

-- Append-only: the point of a progress history is that it cannot be rewritten once written.
create or replace function public.ai_dev_followup_progress_immutable() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'the follow-up progress history is append-only' using errcode = '42501';
end $$;
drop trigger if exists trg_ai_dev_followup_progress_immutable on public.ai_developer_followup_progress;
create trigger trg_ai_dev_followup_progress_immutable
  before update or delete on public.ai_developer_followup_progress
  for each row execute function public.ai_dev_followup_progress_immutable();

-- 4. Criteria are seeded from the text already on the follow-up --------------------------------------------------------
-- Idempotent, so it can be called on every progress write without a migration-time backfill guessing at history.
create or replace function public.ai_dev_followup_seed_criteria(p_followup uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_added integer := 0;
begin
  insert into public.ai_developer_followup_criterion (followup_id, idx, criterion)
  select p_followup, t.idx, t.txt
    from public.ai_developer_followup f
    cross join lateral unnest(f.acceptance_criteria) with ordinality as t(txt, idx)
   where f.id = p_followup and length(btrim(t.txt)) between 5 and 500
  on conflict (followup_id, idx) do nothing;
  get diagnostics v_added = row_count;
  return v_added;
end $$;
revoke all on function public.ai_dev_followup_seed_criteria(uuid) from public, anon, authenticated;

-- 5. Recording progress -------------------------------------------------------------------------------------------------
-- The one write path. It appends an entry, mirrors it into the authoritative activity log, seeds the criteria the first
-- time, and - for a blocker or a dependency - records that fact on the follow-up itself so the next cycle sees it.
create or replace function public.ai_developer_followup_progress_record(
  p_followup uuid,
  p_kind text,
  p_summary text,
  p_detail text default null,
  p_refs jsonb default '{}'::jsonb,
  p_work_state text default 'n_a',
  p_next_action text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype; v_seq integer; v_id bigint; v_actor uuid; v_ticket uuid;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;

  select * into f from public.ai_developer_followup where id = p_followup for update;
  if not found then raise exception 'follow-up not found' using errcode = 'no_data_found'; end if;

  -- Progress belongs to work in flight. A resolved, cancelled or declined follow-up is closed history; reopen it first.
  if f.status in ('resolved', 'cancelled', 'wont_do') then
    raise exception 'this follow-up is % - reopen it before recording more progress', f.status using errcode = 'check_violation';
  end if;
  if p_kind not in ('action', 'finding', 'blocker', 'dependency', 'test_result', 'deployment', 'verification', 'note') then
    raise exception 'unknown progress kind: %', p_kind using errcode = '22023';
  end if;
  if p_work_state not in ('n_a', 'completed', 'verified_in_production') then
    raise exception 'unknown work state: %', p_work_state using errcode = '22023';
  end if;
  -- "Verified in production" is a claim about the world, not about a branch, so it must point at something.
  if p_work_state = 'verified_in_production' and coalesce(p_refs, '{}'::jsonb) = '{}'::jsonb then
    raise exception 'verified work must carry evidence in refs (what was looked at, and where)' using errcode = '22023';
  end if;

  v_actor := public.effective_actor_uuid();
  perform public.ai_dev_followup_seed_criteria(p_followup);

  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_followup_progress where followup_id = p_followup;

  insert into public.ai_developer_followup_progress
    (followup_id, seq, kind, work_state, summary, detail, refs, recorded_by)
  values (p_followup, v_seq, p_kind, p_work_state,
          left(btrim(public.ai_developer_redact(p_summary)), 400),
          case when p_detail is null then null else left(btrim(public.ai_developer_redact(p_detail)), 4000) end,
          coalesce(p_refs, '{}'::jsonb), v_actor)
  returning id into v_id;

  -- `ai_developer_followup` is written ONLY through the ai_developer_followup_* functions (trg_ai_dev_followup_guard),
  -- so the transaction-local flag is set around the updates below exactly as ai_dev_followup_write does.
  perform set_config('app.ai_dev_followup_rpc', 'on', true);

  -- A blocker or a dependency is not just a note: it changes what the next cycle must do. Recorded on the follow-up so a
  -- reader who never opens the history still sees it.
  if p_kind = 'blocker' then
    update public.ai_developer_followup
       set status = case when status in ('open', 'dispatched', 'in_progress') then 'blocked' else status end,
           blocked_reason = left(btrim(p_summary), 500),
           updated_at = now()
     where id = p_followup;
  elsif p_kind = 'dependency' then
    update public.ai_developer_followup
       set dependencies = case when left(btrim(p_summary), 300) = any(dependencies) then dependencies
                               else dependencies || left(btrim(p_summary), 300) end,
           updated_at = now()
     where id = p_followup;
  end if;

  -- Unfinished work survives the cycle: the next action is what the next person or run picks up.
  if p_next_action is not null and length(btrim(p_next_action)) between 5 and 500 then
    update public.ai_developer_followup set next_action = btrim(p_next_action), updated_at = now() where id = p_followup;
  end if;

  perform set_config('app.ai_dev_followup_rpc', 'off', true);

  select th.ticket_id into v_ticket from public.ai_developer_thread th where th.id = f.thread_id;

  -- ONE entry in the authoritative log, keyed on this progress row, so a replay collapses onto the same row.
  perform public.ai_dev_activity_record(
    'followup_progress',
    case p_kind when 'blocker' then 'blocked'
                when 'test_result' then 'info'
                when 'verification' then 'success'
                when 'deployment' then 'success'
                else 'info' end,
    case p_kind when 'verification' then 'Follow-up verified in production: ' when 'blocker' then 'Follow-up blocked: '
                when 'deployment' then 'Follow-up deployment recorded: ' when 'test_result' then 'Follow-up tests: '
                when 'finding' then 'Follow-up finding: ' when 'dependency' then 'Follow-up dependency: '
                else 'Follow-up progress: ' end || btrim(p_summary),
    'followup', 'followup_progress:' || v_id::text, now(),
    p_work_state = 'verified_in_production',
    f.thread_id, null, null, p_followup, v_ticket,
    coalesce(p_refs, '{}'::jsonb) || jsonb_build_object('progress_seq', v_seq, 'work_state', p_work_state));

  return jsonb_build_object('ok', true, 'progress_id', v_id, 'seq', v_seq,
                            'followup_status', (select status from public.ai_developer_followup where id = p_followup));
end $$;

-- 6. Marking one acceptance criterion -----------------------------------------------------------------------------------
create or replace function public.ai_developer_followup_criterion_set(
  p_followup uuid, p_idx integer, p_state text, p_evidence_url text default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid; v_found boolean;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  if p_state not in ('open', 'met_unverified', 'verified_in_production') then
    raise exception 'unknown criterion state: %', p_state using errcode = '22023';
  end if;
  -- Same rule as a progress entry: a claim that something works in production must point at the evidence.
  if p_state = 'verified_in_production' and (p_evidence_url is null or p_evidence_url !~ '^https://') then
    raise exception 'a criterion verified in production needs an https evidence URL' using errcode = '22023';
  end if;

  perform public.ai_dev_followup_seed_criteria(p_followup);
  v_actor := public.effective_actor_uuid();

  update public.ai_developer_followup_criterion
     set state = p_state, evidence_url = p_evidence_url,
         note = case when p_note is null then note else btrim(p_note) end,
         updated_at = now(), updated_by = v_actor
   where followup_id = p_followup and idx = p_idx;
  if not found then raise exception 'criterion % not found on that follow-up', p_idx using errcode = 'no_data_found'; end if;

  return public.ai_developer_followup_progress_list(p_followup);
end $$;

-- 7. Reading the history, the criteria and what is left -----------------------------------------------------------------
create or replace function public.ai_developer_followup_progress_list(p_followup uuid) returns jsonb
language plpgsql security definer stable set search_path = public, pg_temp as $$
declare v_out jsonb;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'followup', (select jsonb_build_object('id', f.id, 'title', f.title, 'status', f.status, 'priority', f.priority,
                                           'protected_area', f.protected_area, 'next_action', f.next_action,
                                           'blocker', f.blocked_reason, 'dependencies', f.dependencies,
                                           'verified_at', f.verified_at)
                   from public.ai_developer_followup f where f.id = p_followup),
    'criteria', coalesce((select jsonb_agg(jsonb_build_object('idx', c.idx, 'criterion', c.criterion, 'state', c.state,
                                                             'evidence_url', c.evidence_url, 'note', c.note)
                                           order by c.idx)
                            from public.ai_developer_followup_criterion c where c.followup_id = p_followup), '[]'::jsonb),
    'criteria_remaining', (select count(*) from public.ai_developer_followup_criterion c
                            where c.followup_id = p_followup and c.state <> 'verified_in_production'),
    'progress', coalesce((select jsonb_agg(jsonb_build_object('seq', p.seq, 'kind', p.kind, 'work_state', p.work_state,
                                                             'summary', p.summary, 'detail', p.detail, 'refs', p.refs,
                                                             'recorded_at', p.recorded_at)
                                           order by p.seq)
                            from public.ai_developer_followup_progress p where p.followup_id = p_followup), '[]'::jsonb))
    into v_out;
  return v_out;
end $$;

-- What the next development cycle should pick up: every follow-up still in flight, with its unmet criteria and the last
-- thing that happened. This is how unfinished work survives a cycle instead of being remembered by a person.
create or replace function public.ai_developer_followup_open_work(p_limit integer default 50) returns jsonb
language plpgsql security definer stable set search_path = public, pg_temp as $$
declare v_out jsonb;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(x order by x->>'priority', x->>'created_at'), '[]'::jsonb) into v_out from (
    select jsonb_build_object(
      'id', f.id, 'title', f.title, 'status', f.status, 'priority', f.priority,
      'protected_area', f.protected_area, 'next_action', f.next_action, 'blocker', f.blocked_reason,
      'created_at', f.created_at,
      'criteria_total', (select count(*) from public.ai_developer_followup_criterion c where c.followup_id = f.id),
      'criteria_remaining', (select count(*) from public.ai_developer_followup_criterion c
                               where c.followup_id = f.id and c.state <> 'verified_in_production'),
      'progress_entries', (select count(*) from public.ai_developer_followup_progress p where p.followup_id = f.id),
      'last_progress', (select jsonb_build_object('seq', p.seq, 'kind', p.kind, 'work_state', p.work_state,
                                                  'summary', p.summary, 'recorded_at', p.recorded_at)
                          from public.ai_developer_followup_progress p
                         where p.followup_id = f.id order by p.seq desc limit 1)) as x
      from public.ai_developer_followup f
     where f.status in ('open', 'dispatched', 'in_progress', 'blocked')
     order by f.created_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))) s;
  return v_out;
end $$;

-- 8. Resolution now requires the criteria to be VERIFIED ----------------------------------------------------------------
-- The old function demanded a note saying what was verified, which a person could write about a merged pull request. That
-- is the mistake this whole system exists to prevent, so the criteria themselves must be verified in production first.
create or replace function public.ai_developer_followup_resolve(p_id uuid, p_verified_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype; v_remaining integer; v_total integer; v_actor uuid;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_verified_note, ''))) < 10 then
    raise exception 'say what you verified (at least 10 characters): a follow-up is not closed by assumption'
      using errcode = 'P0001';
  end if;

  select * into f from public.ai_developer_followup where id = p_id for update;
  if not found then raise exception 'follow-up not found' using errcode = 'no_data_found'; end if;
  if f.status = 'resolved' then return jsonb_build_object('ok', true, 'already', 'resolved'); end if;

  perform public.ai_dev_followup_seed_criteria(p_id);
  select count(*), count(*) filter (where state <> 'verified_in_production')
    into v_total, v_remaining
    from public.ai_developer_followup_criterion where followup_id = p_id;

  if v_total > 0 and v_remaining > 0 then
    raise exception '% of % acceptance criteria are not verified in production yet. Mark each one with ai_developer_followup_criterion_set(), with evidence, before resolving.',
      v_remaining, v_total using errcode = 'check_violation';
  end if;

  v_actor := public.effective_actor_uuid();
  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  update public.ai_developer_followup
     set status = 'resolved', resolution_note = btrim(p_verified_note),
         verified_at = now(), verified_by = v_actor, updated_at = now()
   where id = p_id;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);

  return jsonb_build_object('ok', true, 'status', 'resolved', 'criteria_verified', v_total);
end $$;

-- 9. Grants: the administrator path only ---------------------------------------------------------------------------------
do $$
declare r record; v_names text[] := array[
  'ai_developer_followup_progress_record', 'ai_developer_followup_criterion_set',
  'ai_developer_followup_progress_list', 'ai_developer_followup_open_work', 'ai_developer_followup_resolve'];
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any(v_names)
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;
revoke all on function public.ai_dev_followup_progress_immutable() from public, anon, authenticated;
