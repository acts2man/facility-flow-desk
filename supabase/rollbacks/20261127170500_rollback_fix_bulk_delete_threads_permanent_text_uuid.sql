-- Rollback for 20261127170500_fix_bulk_delete_threads_permanent_text_uuid.sql.
-- Not in supabase/migrations on purpose. Restores the body as it stood, INCLUDING no role check and `thread_id = any(p_ids)`, which fails with
-- "operator does not exist: text = uuid". Use only to undo a confirmed breakage of the fix itself. Grants are not changed.
CREATE OR REPLACE FUNCTION public.bulk_delete_threads_permanent(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  delete from communication_message where thread_id = any(p_ids);
  delete from communication_thread where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end; $function$;
