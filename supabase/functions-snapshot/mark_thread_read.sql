CREATE OR REPLACE FUNCTION public.mark_thread_read(p_thread_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into communication_thread_read_state (thread_id, user_id, read_at, is_read, updated_at)
  values (p_thread_id, auth.uid(), now(), true, now())
  on conflict (thread_id, user_id)
  do update set read_at = now(), is_read = true, updated_at = now();
end;
$function$
