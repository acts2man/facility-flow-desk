CREATE OR REPLACE FUNCTION public.bulk_set_thread_deleted(p_ids uuid[], p_deleted boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  update communication_thread
     set is_deleted = p_deleted,
         deleted_at = case when p_deleted then now() else null end
   where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end; $function$
