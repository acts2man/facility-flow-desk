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
end; $function$
