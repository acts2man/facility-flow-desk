-- live-shaped triggers, grants and storage policies, plus the proof helpers. Throwaway cluster only.
create trigger trg_task_walkthrough_item_guard before insert or delete or update on public.task for each row execute function public.task_walkthrough_item_guard();

-- internal helpers are NOT executable by signed-in logins on live; these ones are
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'overseer\_%' loop
    execute format('revoke all on function %s from public', f.sig);
    if f.proname in ('overseer_can_upload_photo','overseer_can_read_photo','overseer_can_read_object','overseer_can_add_object','overseer_can_change_object','overseer_lock_applies','overseer_url_decode','overseer_visible_doc_types') then
      execute format('grant execute on function %s to authenticated, service_role', f.sig);
    end if;
  end loop;
end $$;
revoke all on function public.maintenance_close(uuid, text, text) from public;
grant execute on function public.maintenance_close(uuid, text, text) to authenticated, service_role;

-- live storage policies (shape): permissive private-bucket policies + the open policy for the old buckets + the four restrictive overseer locks
create policy walkthrough_photos_select on storage.objects for select to authenticated using (bucket_id = 'walkthrough-photos' and public.overseer_can_read_photo(name));
create policy walkthrough_photos_insert on storage.objects for insert to authenticated with check (bucket_id = 'walkthrough-photos' and public.overseer_can_upload_photo(name));
create policy app_buckets_all on storage.objects for all to authenticated using (bucket_id in ('care-home-files','resident-documents')) with check (bucket_id in ('care-home-files','resident-documents'));
create policy overseer_files_lock_select on storage.objects as restrictive for select to authenticated using (not (select public.overseer_lock_applies()) or public.overseer_can_read_object(bucket_id, name));
create policy overseer_files_lock_insert on storage.objects as restrictive for insert to authenticated with check (not (select public.overseer_lock_applies()) or public.overseer_can_add_object(bucket_id, name));
create policy overseer_files_lock_update on storage.objects as restrictive for update to authenticated using (not (select public.overseer_lock_applies()) or public.overseer_can_change_object(bucket_id)) with check (not (select public.overseer_lock_applies()) or public.overseer_can_change_object(bucket_id));
create policy overseer_files_lock_delete on storage.objects as restrictive for delete to authenticated using (not (select public.overseer_lock_applies()) or public.overseer_can_change_object(bucket_id));

-- proof helpers (not part of the product)
create table public.proof_res (n serial, name text, ok boolean, detail text);
grant all on public.proof_res to public; grant all on sequence public.proof_res_n_seq to public;
create function public.chk(p_name text, p_ok boolean, p_detail text default '') returns void language sql as
$$ insert into public.proof_res (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail) $$;
create function public.as_user(p uuid) returns void language sql as $$ select set_config('request.jwt.claim.sub', p::text, true) $$;
-- run a statement as the current role; 'ok' or the SQLSTATE
create function public.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;
create function public.js(p_sql text) returns jsonb language plpgsql as $$
declare r jsonb; begin execute p_sql into r; return r; exception when others then return jsonb_build_object('sqlstate', sqlstate, 'msg', sqlerrm); end $$;
create function public.cnt(p_sql text) returns bigint language plpgsql as $$
declare r bigint; begin execute p_sql into r; return r; exception when others then return -1; end $$;
grant execute on all functions in schema public to public;
