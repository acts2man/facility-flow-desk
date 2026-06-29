CREATE OR REPLACE FUNCTION public.bulk_set_thread_junk(p_ids uuid[], p_junk boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  update communication_thread set is_junk = p_junk where id = any(p_ids);
  get diagnostics n = row_count; return n;
end; $function$
