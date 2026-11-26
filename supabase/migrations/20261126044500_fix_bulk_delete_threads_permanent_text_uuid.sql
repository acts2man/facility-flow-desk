-- Fix: bulk_delete_threads_permanent(uuid[]) fails on every call with "operator does not exist: text = uuid" (SQLSTATE 42883).
--
-- WHY: the first statement is `delete from communication_message where thread_id = any(p_ids)`. On live (read 2026-11-26)
-- communication_message.thread_id is TEXT, while p_ids is uuid[] and communication_thread.id is uuid. PostgreSQL has no
-- text = uuid operator, so the function fails before it deletes anything. The Delete-forever action in the inbox
-- (GHLInboxPanel -> bulkDeleteThreadsPermanent) therefore never worked, and because the first statement fails, neither
-- delete runs: nothing is half-deleted.
--
-- WHAT THIS CHANGES: ONE expression, `thread_id = any(p_ids)` -> `thread_id = any(p_ids::text[])`. The thread delete
-- (uuid = uuid) is untouched. Same signature, same SECURITY DEFINER, same search_path, same return value (rows deleted from
-- communication_thread). No table, policy or data is changed by this migration.
--
-- WHAT THIS DOES NOT CHANGE (deliberate, separate decisions): the function still has NO role check, so any signed-in login can
-- permanently delete any thread by id once it works. Until now the type error hid that. See
-- supabase/tests/definer_revoke_batch1/ROLE_CHECK_PROPOSALS.md (proposal: per-thread access check and/or supervisors only).
-- Merging this therefore turns a broken button into a working one for every signed-in login who can reach it. The UI
-- (GHLInboxPanel) is the only caller; whether to gate it before this merges is the owner's call.
-- Rows in communication_draft / resend_inbound_webhook_log (text thread_id) and communication_thread_folder /
-- communication_thread_read_state (uuid thread_id) are not touched by the function, as before.
--
-- GRANTS (definer-grant guard): PUBLIC and anon stay revoked; authenticated and service_role keep EXECUTE, as after
-- 20261126015400.
--
-- ROLLBACK: supabase/rollbacks/20261126044500_rollback_fix_bulk_delete_threads_permanent_text_uuid.sql (restores the bug).

CREATE OR REPLACE FUNCTION public.bulk_delete_threads_permanent(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  delete from communication_message where thread_id = any(p_ids::text[]);
  delete from communication_thread where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end; $function$;

revoke all on function public.bulk_delete_threads_permanent(uuid[]) from public, anon;
grant execute on function public.bulk_delete_threads_permanent(uuid[]) to authenticated, service_role;
