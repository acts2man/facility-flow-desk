drop policy if exists overseer_files_lock_select on storage.objects;
drop policy if exists overseer_files_lock_insert on storage.objects;
drop policy if exists overseer_files_lock_update on storage.objects;
drop policy if exists overseer_files_lock_delete on storage.objects;
drop function if exists public.overseer_can_change_object(text);
drop function if exists public.overseer_can_add_object(text,text);
drop function if exists public.overseer_can_read_object(text,text);
drop function if exists public.overseer_url_decode(text);
drop function if exists public.overseer_visible_doc_types();
