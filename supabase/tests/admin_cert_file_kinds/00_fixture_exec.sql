-- THROWAWAY CLUSTER ONLY. is_exec_projects_access() with the body read from live on 2026-12-13 (pg_get_functiondef), so the
-- local run uses the same rule. Loaded after the admin_cert_files fixtures and migrations. Not used on live.
create or replace function public.is_exec_projects_access()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in ('executive_director', 'app_manager')
  );
$function$;
revoke all on function public.is_exec_projects_access() from public, anon;
grant execute on function public.is_exec_projects_access() to authenticated;
-- two rows like the two on live: one replaced JPEG, one current PDF, on one certificate
do $$
declare v_p uuid; v_c uuid;
begin
  insert into public.admin_cert_person(legal_name) values ('Local Person') returning id into v_p;
  insert into public.admin_certificate(person_id) values (v_p) returning id into v_c;
  insert into public.admin_cert_file(certificate_id, storage_path, file_name, mime_type, size_bytes, is_current, replaced_at)
    values (v_c, v_c::text || '/1700000000000-old.jpg', 'old.jpg', 'image/jpeg', 479969, false, now() - interval '1 hour');
  insert into public.admin_cert_file(certificate_id, storage_path, file_name, mime_type, size_bytes)
    values (v_c, v_c::text || '/1700000000001-cert.pdf', 'cert.pdf', 'application/pdf', 42231);
  insert into storage.objects(bucket_id, name) values ('admin-certificate-files', v_c::text || '/1700000000000-old.jpg'), ('admin-certificate-files', v_c::text || '/1700000000001-cert.pdf');
end $$;
