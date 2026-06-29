CREATE OR REPLACE FUNCTION public.bulk_set_thread_folder(p_ids uuid[], p_folder_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer; uid uuid := auth.uid();
begin
  if p_folder_id is null then
    delete from communication_thread_folder where user_id = uid and thread_id = any(p_ids);
    get diagnostics n = row_count; return n;
  end if;
  if not exists (select 1 from communication_folder where id = p_folder_id and created_by = uid) then
    return 0;
  end if;
  insert into communication_thread_folder (thread_id, user_id, folder_id)
  select t, uid, p_folder_id from unnest(p_ids) as t
  on conflict (thread_id, user_id) do update set folder_id = excluded.folder_id, created_at = now();
  get diagnostics n = row_count; return n;
end; $function$
