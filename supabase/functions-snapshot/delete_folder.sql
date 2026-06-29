CREATE OR REPLACE FUNCTION public.delete_folder(p_folder_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  delete from communication_thread_folder where folder_id = p_folder_id and user_id = auth.uid();
  delete from communication_folder where id = p_folder_id and created_by = auth.uid();
end; $function$
