-- AI Developer: ticket-linked engineering threads (persistent chat) and a scoped credential for the owner's own Claude Code session.
-- REVIEW / APPLY VIA THE NORMAL MIGRATION PIPELINE ONLY (merge to main). Do not apply through the Supabase MCP.
--
-- Design (docs/agent/UNIFIED_AI_SUPPORT.md):
--   * Nothing in Postgres calls a model. Nothing here stores a Claude credential. The assistant side of a thread is written by the
--     owner's own Claude Code session through the ai_dev_session_* functions below, authenticated by a separate, revocable token whose
--     SHA-256 alone is stored (same pattern as ai_developer_worker_credential, but a different table and a different set of functions).
--   * The existing Codespace worker, ai_developer_job, its statuses and ai_dev_worker_* functions are NOT changed.
--   * A thread is the "engineering assignment" linked to a support ticket (one thread per ticket).
--   * Browsers write no thread column directly. The owner acts only through the ai_developer_* functions (active platform admin who
--     created the thread). protected_review is sticky: once true it can never be cleared.

-- 1. Tables ---------------------------------------------------------------------------------------------------------------------------
create table if not exists public.ai_developer_thread (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null default auth.uid() references auth.users(id),
  ticket_id uuid references public.support_ticket(id) on delete set null,
  title text not null check (length(btrim(title)) between 3 and 200),
  classification text check (classification in ('bug', 'missing_feature', 'data_problem', 'configuration_problem', 'user_question', 'needs_clarification')),
  module_id text check (module_id ~ '^[a-z][a-z0-9_]{1,40}$'),
  protected_review boolean not null default false,
  clarifying_questions jsonb not null default '[]'::jsonb check (jsonb_typeof(clarifying_questions) = 'array' and length(clarifying_questions::text) <= 3000),
  engineering_status text not null default 'discussing' check (engineering_status in
    ('discussing', 'needs_clarification', 'plan_proposed', 'plan_approved', 'in_progress', 'pr_open', 'closed')),
  approved_plan_message_id bigint,
  approved_plan_sha256 text check (approved_plan_sha256 is null or approved_plan_sha256 ~ '^[0-9a-f]{64}$'),
  plan_approved_at timestamptz,
  draft_pr_url text check (draft_pr_url is null or draft_pr_url ~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ai_developer_thread_one_per_ticket on public.ai_developer_thread (ticket_id) where ticket_id is not null;
create index if not exists ai_developer_thread_owner_updated_idx on public.ai_developer_thread (created_by, updated_at desc);

create table if not exists public.ai_developer_message (
  id bigint generated always as identity primary key,
  thread_id uuid not null references public.ai_developer_thread(id) on delete cascade,
  author_kind text not null check (author_kind in ('owner', 'claude_code', 'system')),
  kind text not null default 'message' check (kind in ('message', 'question', 'plan', 'finding', 'status')),
  body text not null check (length(btrim(body)) between 1 and 8000),
  created_at timestamptz not null default now()
);
create index if not exists ai_developer_message_thread_idx on public.ai_developer_message (thread_id, id);

alter table public.ai_developer_thread enable row level security;
alter table public.ai_developer_message enable row level security;
revoke all on public.ai_developer_thread, public.ai_developer_message from public, anon, authenticated;
grant select on public.ai_developer_thread, public.ai_developer_message to authenticated;

create policy "ai_developer_thread_owner_select" on public.ai_developer_thread for select to authenticated
  using (created_by = (select auth.uid()) and exists (select 1 from public.user_profile up where up.id = (select auth.uid()) and up.role = 'admin'));
create policy "ai_developer_message_owner_select" on public.ai_developer_message for select to authenticated
  using (exists (select 1 from public.ai_developer_thread t join public.user_profile up on up.id = t.created_by
                  where t.id = ai_developer_message.thread_id and t.created_by = (select auth.uid()) and up.role = 'admin'));

-- protected_review is sticky (fail closed on money / access code).
create or replace function public.ai_developer_thread_protected_sticky() returns trigger language plpgsql as $$
begin
  if old.protected_review and not new.protected_review then new.protected_review := true; end if;
  return new;
end $$;
create trigger ai_developer_thread_protected_sticky before update on public.ai_developer_thread
  for each row execute function public.ai_developer_thread_protected_sticky();

-- 2. Session credential (the owner's Claude Code session; NOT a Claude credential) ----------------------------------------------------
create table if not exists public.ai_developer_session_credential (
  id bigint generated always as identity primary key,
  token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  label text not null default 'Claude Code session',
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
alter table public.ai_developer_session_credential enable row level security;
revoke all on public.ai_developer_session_credential from public, anon, authenticated;

create or replace function public.ai_developer_session_check(p_token text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_owner uuid;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43,128}$' then raise exception 'session credential refused' using errcode = '42501'; end if;
  select c.created_by into v_owner from public.ai_developer_session_credential c
   where c.revoked_at is null and c.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and exists (select 1 from public.user_profile up where up.id = c.created_by and up.role = 'admin' and coalesce(up.is_active, false));
  if v_owner is null then raise exception 'session credential refused' using errcode = '42501'; end if;
  update public.ai_developer_session_credential set last_used_at = now()
   where revoked_at is null and token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  return v_owner;
end $$;
revoke all on function public.ai_developer_session_check(text) from public, anon, authenticated;

create or replace function public.ai_developer_register_session(p_token_sha256 text, p_label text default 'Claude Code session')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can connect a session' using errcode = '42501'; end if;
  if p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'token hash must be 64 hex characters' using errcode = '22023'; end if;
  update public.ai_developer_session_credential set revoked_at = now() where revoked_at is null and created_by = auth.uid();
  insert into public.ai_developer_session_credential (token_sha256, label, created_by) values (p_token_sha256, left(coalesce(nullif(btrim(p_label), ''), 'Claude Code session'), 80), auth.uid());
end $$;

create or replace function public.ai_developer_revoke_session() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can disconnect a session' using errcode = '42501'; end if;
  update public.ai_developer_session_credential set revoked_at = now() where revoked_at is null and created_by = auth.uid();
end $$;

create or replace function public.ai_developer_session_connection() returns table (connected boolean, last_used_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return query select exists (select 1 from public.ai_developer_session_credential c where c.revoked_at is null and c.created_by = auth.uid()),
                      (select max(c.last_used_at) from public.ai_developer_session_credential c where c.created_by = auth.uid());
end $$;

-- 3. Redaction + ticket context -------------------------------------------------------------------------------------------------------
-- Text leaving the database for the owner's Claude Code session is masked first: resident care records are not meant to travel.
create or replace function public.ai_developer_redact(p_text text) returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(coalesce(p_text, ''), '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g'),
               '\m\d{3}[- ]?\d{2}[- ]?\d{4}\M', '[ssn]', 'g'),
             '(\+?1[ .-]?)?\(?\m\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\M', '[phone]', 'g'),
           '\m\d{9,}\M', '[number]', 'g')
$$;
revoke all on function public.ai_developer_redact(text) from public, anon, authenticated;

create or replace function public.ai_developer_thread_context_raw(p_thread_id uuid, p_redact boolean) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t public.ai_developer_thread%rowtype;
  tk public.support_ticket%rowtype;
  r boolean := p_redact;
  diag jsonb;
begin
  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.ticket_id is null then return jsonb_build_object('thread_id', t.id, 'ticket', null); end if;
  select * into tk from public.support_ticket where id = t.ticket_id;
  if not found then return jsonb_build_object('thread_id', t.id, 'ticket', null); end if;
  diag := tk.ai_diagnosis;
  return jsonb_build_object(
    'thread_id', t.id,
    'redacted', r,
    'ticket', jsonb_build_object(
      'ticket_number', tk.ticket_number, 'category', tk.category, 'status', tk.status, 'priority', tk.priority, 'created_at', tk.created_at,
      'subject', case when r then public.ai_developer_redact(tk.subject) else tk.subject end,
      'description', case when r then public.ai_developer_redact(tk.description) else tk.description end,
      'reporter_role', tk.page_context->>'role', 'referrer_path', tk.page_context->>'referrerPath'),
    'prior_triage', case when diag is null then null else jsonb_build_object(
      'confidence', diag->>'confidence', 'fix_type', coalesce(diag->>'proposed_fix_type', diag->>'fix_type'),
      'classification', diag->'engineering'->>'classification',
      'root_cause', left(case when r then public.ai_developer_redact(diag->>'root_cause') else diag->>'root_cause' end, 2000),
      'proposed_fix', left(case when r then public.ai_developer_redact(diag->>'proposed_fix_description') else diag->>'proposed_fix_description' end, 2000),
      'evidence', left(case when r then public.ai_developer_redact(diag->>'evidence') else diag->>'evidence' end, 3000),
      'generated_at', diag->>'generated_at') end,
    'messages', coalesce((select jsonb_agg(m order by m.created_at) from (
        select tm.created_at, tm.author_kind, tm.kind, tm.is_internal,
               left(case when r then public.ai_developer_redact(tm.body) else tm.body end, 2000) as body
          from public.ticket_message tm where tm.ticket_id = tk.id and tm.kind in ('message', 'internal_note')
         order by tm.created_at desc limit 40) m), '[]'::jsonb));
end $$;
revoke all on function public.ai_developer_thread_context_raw(uuid, boolean) from public, anon, authenticated;

create or replace function public.ai_developer_thread_context(p_thread_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if not exists (select 1 from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid()) then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  return public.ai_developer_thread_context_raw(p_thread_id, false);
end $$;

-- 4. Owner functions ------------------------------------------------------------------------------------------------------------------
create or replace function public.ai_developer_open_ticket_thread(p_ticket_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; tk public.support_ticket%rowtype; v_class text; v_mod text; v_q jsonb;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can open an engineering thread' using errcode = '42501'; end if;
  select * into tk from public.support_ticket where id = p_ticket_id;
  if not found then raise exception 'unknown ticket' using errcode = 'P0002'; end if;
  select id into v_id from public.ai_developer_thread where ticket_id = p_ticket_id;
  if v_id is not null then
    if not exists (select 1 from public.ai_developer_thread where id = v_id and created_by = auth.uid()) then raise exception 'this ticket already has a thread owned by another administrator' using errcode = '42501'; end if;
    return v_id;
  end if;
  v_class := tk.ai_diagnosis->'engineering'->>'classification';
  if v_class not in ('bug', 'missing_feature', 'data_problem', 'configuration_problem', 'user_question', 'needs_clarification') then v_class := null; end if;
  v_mod := tk.ai_diagnosis->'engineering'->>'module_id';
  if v_mod !~ '^[a-z][a-z0-9_]{1,40}$' then v_mod := null; end if;
  v_q := case when jsonb_typeof(tk.ai_diagnosis->'engineering'->'clarifying_questions') = 'array' then tk.ai_diagnosis->'engineering'->'clarifying_questions' else '[]'::jsonb end;
  insert into public.ai_developer_thread (ticket_id, title, classification, module_id, protected_review, clarifying_questions, engineering_status)
  values (p_ticket_id, left(coalesce(tk.ticket_number, 'Ticket') || ': ' || coalesce(nullif(btrim(tk.subject), ''), 'support ticket'), 200), v_class, v_mod,
          coalesce((tk.ai_diagnosis->'engineering'->>'protected_review')::boolean, false),
          v_q, case when v_class = 'needs_clarification' then 'needs_clarification' else 'discussing' end)
  returning id into v_id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (v_id, 'system', 'status', 'Thread opened for ' || coalesce(tk.ticket_number, 'a support ticket') || '. The AI Developer reads the ticket and its existing triage through authorized, read-only context; it does not trust the earlier diagnosis without checking it.');
  return v_id;
end $$;

create or replace function public.ai_developer_post_message(p_thread_id uuid, p_body text) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_status text;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select engineering_status into v_status from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid();
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if v_status = 'closed' then raise exception 'this thread is closed' using errcode = 'P0001'; end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'owner', 'message', btrim(p_body)) returning id into v_id;
  update public.ai_developer_thread set updated_at = now(),
         engineering_status = case when engineering_status = 'needs_clarification' then 'discussing' else engineering_status end
   where id = p_thread_id;
  return v_id;
end $$;

-- Approval is bound to the exact plan text the owner saw (sha256 of the message body). A protected module needs an explicit acknowledgement.
create or replace function public.ai_developer_thread_approve_plan(p_thread_id uuid, p_message_id bigint, p_plan_sha256 text, p_protected_ack boolean default false)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.ai_developer_thread%rowtype; m public.ai_developer_message%rowtype; v_latest bigint;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can approve a plan' using errcode = '42501'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid() for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.engineering_status <> 'plan_proposed' then raise exception 'no plan is waiting for approval' using errcode = 'P0001'; end if;
  select * into m from public.ai_developer_message where id = p_message_id and thread_id = p_thread_id and kind = 'plan' and author_kind = 'claude_code';
  if not found then raise exception 'that is not a plan message in this thread' using errcode = 'P0001'; end if;
  select max(id) into v_latest from public.ai_developer_message where thread_id = p_thread_id and kind = 'plan';
  if m.id <> v_latest then raise exception 'a newer plan exists; review it instead' using errcode = 'P0001'; end if;
  if encode(sha256(convert_to(m.body, 'UTF8')), 'hex') <> p_plan_sha256 then raise exception 'the plan changed after you opened it; reload and review it again' using errcode = 'P0001'; end if;
  if t.protected_review and not coalesce(p_protected_ack, false) then
    raise exception 'this ticket touches protected billing / payroll / access code: acknowledge the protected review to approve' using errcode = 'P0001';
  end if;
  update public.ai_developer_thread set engineering_status = 'plan_approved', approved_plan_message_id = m.id, approved_plan_sha256 = p_plan_sha256,
         plan_approved_at = now(), updated_at = now() where id = p_thread_id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (p_thread_id, 'system', 'status', 'Plan approved by the owner (plan ' || left(p_plan_sha256, 12) || ')' || case when t.protected_review then ' with protected review acknowledged' else '' end
          || '. Implementation may start in a Claude Code session. Nothing will be merged or deployed by this system.');
end $$;

create or replace function public.ai_developer_thread_close(p_thread_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_thread set engineering_status = 'closed', updated_at = now() where id = p_thread_id and created_by = auth.uid();
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
end $$;

-- The owner's browser records the deterministic triage (rules in triageClassification.ts); the flag can only move toward protected.
create or replace function public.ai_developer_thread_set_triage(p_thread_id uuid, p_classification text, p_module_id text, p_protected boolean, p_questions jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_thread set classification = p_classification, module_id = p_module_id,
         protected_review = protected_review or coalesce(p_protected, false),
         clarifying_questions = case when jsonb_typeof(p_questions) = 'array' then p_questions else '[]'::jsonb end,
         engineering_status = case when engineering_status = 'discussing' and p_classification = 'needs_clarification' then 'needs_clarification' else engineering_status end,
         updated_at = now()
   where id = p_thread_id and created_by = auth.uid();
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
end $$;

-- 5. Session functions (token-gated; the owner's Claude Code session) ------------------------------------------------------------------
create or replace function public.ai_dev_session_threads(p_token text) returns table (thread_id uuid, title text, engineering_status text, protected_review boolean, waiting_for_reply boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_owner uuid := public.ai_developer_session_check(p_token);
begin
  return query select t.id, t.title, t.engineering_status, t.protected_review,
      coalesce((select m.author_kind = 'owner' from public.ai_developer_message m where m.thread_id = t.id and m.author_kind <> 'system' order by m.id desc limit 1), false)
    from public.ai_developer_thread t where t.created_by = v_owner and t.engineering_status <> 'closed' order by t.updated_at desc limit 50;
end $$;

create or replace function public.ai_dev_session_thread(p_token text, p_thread_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_owner uuid := public.ai_developer_session_check(p_token); t public.ai_developer_thread%rowtype;
begin
  select * into t from public.ai_developer_thread where id = p_thread_id and created_by = v_owner;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'thread', jsonb_build_object('id', t.id, 'title', t.title, 'engineering_status', t.engineering_status, 'classification', t.classification, 'module_id', t.module_id,
                                 'protected_review', t.protected_review, 'approved_plan_sha256', t.approved_plan_sha256, 'draft_pr_url', t.draft_pr_url),
    'context', public.ai_developer_thread_context_raw(p_thread_id, true),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'author', m.author_kind, 'kind', m.kind, 'body', m.body, 'at', m.created_at) order by m.id)
                           from (select * from public.ai_developer_message where thread_id = p_thread_id order by id desc limit 60) m), '[]'::jsonb));
end $$;

create or replace function public.ai_dev_session_post(p_token text, p_thread_id uuid, p_kind text, p_body text) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_owner uuid := public.ai_developer_session_check(p_token); v_id bigint; v_status text;
begin
  if p_kind not in ('message', 'question', 'plan', 'finding') then raise exception 'kind must be message, question, plan or finding' using errcode = '22023'; end if;
  select engineering_status into v_status from public.ai_developer_thread where id = p_thread_id and created_by = v_owner for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if v_status = 'closed' then raise exception 'this thread is closed' using errcode = 'P0001'; end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'claude_code', p_kind, btrim(p_body)) returning id into v_id;
  -- A new plan always needs a fresh approval; a question moves the thread to "needs clarification" unless work already started.
  update public.ai_developer_thread set updated_at = now(),
         engineering_status = case
           when p_kind = 'plan' and engineering_status in ('discussing', 'needs_clarification', 'plan_proposed', 'plan_approved') then 'plan_proposed'
           when p_kind = 'question' and engineering_status in ('discussing', 'plan_proposed') then 'needs_clarification'
           else engineering_status end,
         approved_plan_message_id = case when p_kind = 'plan' and engineering_status in ('plan_approved') then null else approved_plan_message_id end,
         approved_plan_sha256 = case when p_kind = 'plan' and engineering_status in ('plan_approved') then null else approved_plan_sha256 end,
         plan_approved_at = case when p_kind = 'plan' and engineering_status in ('plan_approved') then null else plan_approved_at end
   where id = p_thread_id;
  return v_id;
end $$;

create or replace function public.ai_dev_session_start(p_token text, p_thread_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_owner uuid := public.ai_developer_session_check(p_token);
begin
  update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now()
   where id = p_thread_id and created_by = v_owner and engineering_status = 'plan_approved';
  if not found then raise exception 'implementation needs an approved plan' using errcode = 'P0001'; end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status', 'A Claude Code session started implementing the approved plan.');
end $$;

create or replace function public.ai_dev_session_set_pr(p_token text, p_thread_id uuid, p_url text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_owner uuid := public.ai_developer_session_check(p_token);
begin
  if p_url is null or p_url !~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$' then raise exception 'only a pull request in this repository can be recorded' using errcode = '22023'; end if;
  update public.ai_developer_thread set draft_pr_url = p_url, engineering_status = 'pr_open', updated_at = now()
   where id = p_thread_id and created_by = v_owner and engineering_status = 'in_progress';
  if not found then raise exception 'a pull request can be recorded only while implementation is in progress' using errcode = 'P0001'; end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status', 'Draft pull request recorded: ' || p_url || ' - review it on GitHub; merging is your decision.');
end $$;

-- 6. Grants ---------------------------------------------------------------------------------------------------------------------------
revoke all on function public.ai_developer_thread_context(uuid), public.ai_developer_open_ticket_thread(uuid), public.ai_developer_post_message(uuid, text),
  public.ai_developer_thread_approve_plan(uuid, bigint, text, boolean), public.ai_developer_thread_close(uuid),
  public.ai_developer_thread_set_triage(uuid, text, text, boolean, jsonb), public.ai_developer_register_session(text, text),
  public.ai_developer_revoke_session(), public.ai_developer_session_connection(),
  public.ai_dev_session_threads(text), public.ai_dev_session_thread(text, uuid), public.ai_dev_session_post(text, uuid, text, text),
  public.ai_dev_session_start(text, uuid), public.ai_dev_session_set_pr(text, uuid, text) from public, anon, authenticated;
grant execute on function public.ai_developer_thread_context(uuid), public.ai_developer_open_ticket_thread(uuid), public.ai_developer_post_message(uuid, text),
  public.ai_developer_thread_approve_plan(uuid, bigint, text, boolean), public.ai_developer_thread_close(uuid),
  public.ai_developer_thread_set_triage(uuid, text, text, boolean, jsonb), public.ai_developer_register_session(text, text),
  public.ai_developer_revoke_session(), public.ai_developer_session_connection() to authenticated;
grant execute on function public.ai_dev_session_threads(text), public.ai_dev_session_thread(text, uuid), public.ai_dev_session_post(text, uuid, text, text),
  public.ai_dev_session_start(text, uuid), public.ai_dev_session_set_pr(text, uuid, text) to anon, authenticated;
