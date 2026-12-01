-- bulk_delete_threads_permanent(uuid[]): fix the "text = uuid" error AND restrict who may call it (owner decision, option A).
--
-- 1. THE BUG: the first statement, `delete from communication_message where thread_id = any(p_ids)`, compared a TEXT column
--    (communication_message.thread_id, read on live 2026-11-26) with uuid[] and failed with SQLSTATE 42883 on every call, before
--    either delete ran. Fix: `any(p_ids::text[])`. The thread delete (uuid = uuid) is untouched.
--
-- 2. WHO MAY CALL IT (owner decision from Troy, option A): ONLY the Executive Director and the App Manager seats.
--    The function previously had no role check at all, so once the type error is fixed any signed-in login could have
--    permanently deleted any thread. It now starts with
--        if not public.is_legal_exec() then raise exception ... using errcode = '42501'; end if;
--    BEFORE any delete runs. A refused caller changes nothing.
--    Helper used: public.is_legal_exec() = an ACTIVE login whose PRIMARY functional role (functional_assignment.assigned_role)
--    is executive_director or app_manager, read from auth.uid(). It is the CRM's existing predicate for exactly those two seats
--    (also the body of is_security_policy_exec(), is_licensing_admin() and is_exec_projects_access()). It is NOT is_exec(), which
--    means platform role 'admin' and is a different set. additional_roles, tab_access and a finance/accounting seat do NOT pass.
--    Coupling note: if the lawsuit gate is ever changed, this function follows it; "Lawsuits never widen" (CLAUDE.md) keeps that
--    safe, and the dry run fails if the set stops being exactly these two roles.
--
-- UNCHANGED: signature, SECURITY DEFINER, search_path, return value (rows deleted from communication_thread), and the grants:
-- PUBLIC and anon revoked, authenticated and service_role keep EXECUTE (the check is inside the function; a non-exec caller is
-- refused with 42501 at the first statement). service_role has no auth.uid(), so it is refused too: no scheduler or edge function
-- calls this (the only caller is the inbox "Delete forever" action, GHLInboxPanel).
--
-- NOT CHANGED HERE: the inbox button is still shown to everyone who can open the inbox; a refused caller gets an error from the
-- server. Hiding it for other roles is a client change and is not part of this migration.
-- Rows in communication_draft / resend_inbound_webhook_log (text thread_id) and communication_thread_folder / _read_state
-- (uuid thread_id) are not touched by the function, as before.
--
-- ROLLBACK: supabase/rollbacks/20261127170500_rollback_fix_bulk_delete_threads_permanent_text_uuid.sql (restores the original
-- body: no role check, and the text = uuid bug).

CREATE OR REPLACE FUNCTION public.bulk_delete_threads_permanent(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  if not public.is_legal_exec() then
    raise exception 'bulk_delete_threads_permanent: only the Executive Director and App Manager seats may permanently delete threads'
      using errcode = '42501';
  end if;
  delete from communication_message where thread_id = any(p_ids::text[]);
  delete from communication_thread where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end; $function$;

revoke all on function public.bulk_delete_threads_permanent(uuid[]) from public, anon;
grant execute on function public.bulk_delete_threads_permanent(uuid[]) to authenticated, service_role;
