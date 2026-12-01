-- A follow-up's engineering thread belongs to the administrator who recorded it, when that person can still open it.
--
-- WHAT HAPPENS TODAY. `ai_dev_followup_ensure_thread` (20261123002900) gives a ticket-less follow-up a thread owned by
-- `ai_dev_assess_owner()`, which is `order by up.id limit 1` over the active platform admins - i.e. whichever admin
-- happens to sort first by UUID. There are four active platform admins on live (read 2026-11-23), so a follow-up
-- recorded by one administrator appears in a DIFFERENT administrator's /ai-developer queue, because
-- `ai_developer_engineering_overview()` is scoped by `created_by`. The person who recorded the work cannot see it.
--
-- WHY `ai_dev_assess_owner()` IS RIGHT WHERE IT IS USED, AND WRONG HERE. Stage B's autonomous assessment has no
-- recorder at all: a cron job turns a support ticket into a thread, so SOME administrator has to own it and "the first
-- active admin" is as good a rule as any. A follow-up is different - it is recorded by a caller, and
-- `ai_developer_followup.created_by` already holds who that was. Discarding a known owner in favour of an arbitrary
-- one is the defect.
--
-- THE CORRECTION, narrowly scoped. Prefer the follow-up's own `created_by`, but ONLY when that person is an active
-- platform admin by exactly the predicate `ai_developer_is_admin()` applies to the current session
-- (`user_profile.role = 'admin' and is_active`) - because that, and only that, is who can open /ai-developer. Anyone
-- else, or a NULL (a system-recorded follow-up has no recorder), falls through to `ai_dev_assess_owner()` exactly as
-- now; with no active admin at all it still returns NULL and the follow-up stays thread-less rather than ownerless.
-- So no one is widened: the owner is always an active platform admin either way, and the only change is WHICH one.
--
-- NOT CHANGED: `ai_dev_assess_owner()` itself (Stage B keeps its rule), the fallback, the thread's shape and message,
-- the guard flag around the follow-up update, who may call this (service_role only), and every other function in the
-- cycle. Threads already created keep their owner - this is not retrospective, and reassigning an existing thread
-- would be a different decision with its own audit question.

create or replace function public.ai_dev_followup_thread_owner(p_followup uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $fn$
  -- The recorder, when they can still open /ai-developer...
  select coalesce(
    (select up.id
       from public.ai_developer_followup f
       join public.user_profile up on up.id = f.created_by
      where f.id = p_followup and up.role = 'admin' and coalesce(up.is_active, false)),
    -- ...otherwise the rule Stage B uses, unchanged.
    public.ai_dev_assess_owner());
$fn$;
revoke all on function public.ai_dev_followup_thread_owner(uuid) from public, anon, authenticated;
grant execute on function public.ai_dev_followup_thread_owner(uuid) to service_role;

comment on function public.ai_dev_followup_thread_owner(uuid) is
  'Which administrator owns the engineering thread of a ticket-less follow-up: the administrator who recorded it when they are still an active platform admin, else ai_dev_assess_owner(). Ownership decides whose /ai-developer queue shows it, so it must always be someone who can open that page.';

-- `ai_dev_followup_ensure_thread`, with ONE line changed: where the owner comes from. Everything else is the
-- 20261123002900 body verbatim.
create or replace function public.ai_dev_followup_ensure_thread(p_followup uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare f public.ai_developer_followup%rowtype; v_owner uuid; v_thread uuid;
begin
  select * into f from public.ai_developer_followup where id = p_followup for update;
  if not found then return null; end if;
  if f.thread_id is not null then return f.thread_id; end if;

  -- The thread must belong to someone: /ai-developer is scoped by created_by and the dispatcher has no session.
  -- Prefer the administrator who recorded this follow-up; fall back to ai_dev_assess_owner() exactly as before.
  v_owner := public.ai_dev_followup_thread_owner(p_followup);
  if v_owner is null then return null; end if;   -- fail soft: the follow-up stays thread-less rather than ownerless

  insert into public.ai_developer_thread (ticket_id, source, request_text, title, module_id, engineering_status, created_by)
  values (null, 'direct',
          left('Follow-up recorded by the AI Developer: ' || f.problem
               || E'\n\nExpected outcome: ' || f.expected_outcome, 4000),
          left(f.title, 200),
          (select m from unnest(f.modules) m where m ~ '^[a-z][a-z0-9_]{1,40}$' limit 1),
          'discussing', v_owner)
  returning id into v_thread;

  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (v_thread, 'system', 'status',
    'Opened for a follow-up the AI Developer recorded against its own work, so it can be picked up by a later development '
    || 'cycle instead of waiting for someone to retype it. Its progress history and acceptance criteria travel with it, and '
    || 'it stays open until every criterion is verified in production.');

  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  update public.ai_developer_followup set thread_id = v_thread, updated_at = now() where id = p_followup;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);
  return v_thread;
end $fn$;
revoke all on function public.ai_dev_followup_ensure_thread(uuid) from public, anon, authenticated;
