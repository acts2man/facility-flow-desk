-- MODEL of two live objects the docs-and-checklist proof needs, for a THROWAWAY PostgreSQL cluster only. Loaded after the
-- committed Part 1 and files migrations.
-- is_exec_projects_access(): body copied verbatim from live (read 2026-12-13). It exists on live already; it is not created by the migration.
create function public.is_exec_projects_access() returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $function$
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
-- rows that exist BEFORE the migration: two certificate files (one replaced) and three ticks, so "existing rows unchanged" is not vacuous
insert into public.admin_cert_person(id, legal_name) values ('00000000-0000-0000-0000-0000000000a1', 'zz existing person');
insert into public.admin_certificate(id, person_id) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1');
insert into public.admin_cert_file(certificate_id, storage_path, file_name, mime_type, size_bytes, is_current, replaced_at)
  values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1/1700000000100-old.pdf', 'old.pdf', 'application/pdf', 100, false, now() - interval '1 day'),
         ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1/1700000000101-new.pdf', 'new.pdf', 'application/pdf', 100, true, null);
insert into public.admin_cert_packet_item(certificate_id, item_key, done, done_at) values
  ('00000000-0000-0000-0000-0000000000b1', 'new:fee_check', true, now() - interval '2 days'),
  ('00000000-0000-0000-0000-0000000000b1', 'renewal:fee_check', false, null),
  ('00000000-0000-0000-0000-0000000000b1', 'new:lic_508', true, now() - interval '3 days');
