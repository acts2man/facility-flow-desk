-- Close the window the recheck flag left open.
--
-- ai_dev_clear_stale_protection lowers the sticky protected_review guard by
-- setting app.ai_dev_protection_recheck with set_config(..., is_local => true).
-- "local" there means FOR THE TRANSACTION, not for the statement. So after one
-- legitimate call, every later statement in the SAME transaction could clear
-- protected_review with a plain UPDATE, because the trigger saw the flag still
-- set. Its own rolled-back proof caught it: "a plain UPDATE still cannot clear
-- the flag" failed, but only when it ran after a successful clear.
--
-- PostgREST gives each RPC its own transaction, so no caller can reach it
-- today. It is a latent hole, not a live one - but it is exactly the kind that
-- becomes live the moment some other function calls this one and then does its
-- own bookkeeping.
--
-- The fix is to put the flag back down as soon as the UPDATE it exists for has
-- run, so it is set across one statement instead of the rest of the
-- transaction. Nothing else about the function changes.

create or replace function public.ai_dev_clear_stale_protection(p_thread_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype; v_actor uuid;
begin
  if public.ai_developer_is_admin() is not true
     and coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) not between 20 and 500 then
    raise exception 'record a reason of 20 to 500 characters' using errcode = '22023';
  end if;

  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'no such thread' using errcode = 'P0001'; end if;
  if not t.protected_review then
    return jsonb_build_object('cleared', false, 'reason', 'this thread is not flagged');
  end if;

  select * into a from public.ai_developer_assessment where thread_id = t.id order by revision desc limit 1;
  if not found or a.protected_area then
    raise exception 'the assessment still records protected_area; reassess instead' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.ai_developer_github_link x where x.thread_id = t.id
               and (x.protected_review_required or x.policy_state = 'protected')) then
    raise exception 'a link on this thread still carries a protected-code finding' using errcode = 'P0001';
  end if;

  v_actor := public.effective_actor_uuid(auth.uid());
  perform set_config('app.ai_dev_protection_recheck', 'on', true);
  update public.ai_developer_thread set protected_review = false, updated_at = now() where id = t.id;
  -- Down again immediately: the guard is lowered for ONE statement, not for
  -- the rest of the transaction.
  perform set_config('app.ai_dev_protection_recheck', '', true);

  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status',
          'Protected-code review cleared: the path policy that stopped this work no longer treats it as protected. '
          || public.ai_developer_redact(btrim(p_reason)));

  return jsonb_build_object('cleared', true, 'thread_id', t.id, 'actor', v_actor);
end;
$function$;

revoke all on function public.ai_dev_clear_stale_protection(uuid, text) from public, anon;
grant execute on function public.ai_dev_clear_stale_protection(uuid, text) to authenticated, service_role;
