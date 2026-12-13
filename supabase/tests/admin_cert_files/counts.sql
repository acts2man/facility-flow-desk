select 'ledger: newest version / rows' as what, (select max(version) from supabase_migrations.schema_migrations) || ' / ' || (select count(*) from supabase_migrations.schema_migrations) as value
union all select 'admin_cert_person rows', (select count(*)::text from public.admin_cert_person)
union all select 'admin_certificate rows', (select count(*)::text from public.admin_certificate)
union all select 'admin_cert_home rows', (select count(*)::text from public.admin_cert_home)
union all select 'admin_cert_session rows', (select count(*)::text from public.admin_cert_session)
union all select 'admin_cert_packet_item rows', (select count(*)::text from public.admin_cert_packet_item)
union all select 'admin_cert_update rows', (select count(*)::text from public.admin_cert_update)
union all select 'admin_cert_settings rows', (select count(*)::text from public.admin_cert_settings)
union all select 'admin_cert_file', case when to_regclass('public.admin_cert_file') is null then 'table does not exist'
    else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.admin_cert_file', false, true, '')))[1]::text || ' rows' end
union all select 'bucket list: count / md5 of (id, public, limit, types)', (select count(*) || ' / ' || md5(coalesce(string_agg(id || ':' || public::text || ':' || coalesce(file_size_limit::text, '') || ':' || coalesce(allowed_mime_types::text, ''), '|' order by id), '')) from storage.buckets)
union all select 'bucket admin-certificate-files present', (select count(*)::text from storage.buckets where id = 'admin-certificate-files')
union all select 'storage.objects in admin-certificate-files', (select count(*)::text from storage.objects where bucket_id = 'admin-certificate-files')
union all select 'storage.objects policies: count / md5', (select count(*) || ' / ' || md5(coalesce(string_agg(policyname || ':' || cmd || ':' || permissive || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by policyname), '')) from pg_policies where schemaname = 'storage' and tablename = 'objects')
union all select 'storage.objects policies naming the new bucket', (select count(*)::text from pg_policies where schemaname = 'storage' and tablename = 'objects' and (coalesce(qual, '') || coalesce(with_check, '')) like '%admin-certificate-files%')
union all select 'care-home-files: public / objects / md5 of names', (select (select public::text from storage.buckets where id = 'care-home-files') || ' / ' || count(*) || ' / ' || md5(coalesce(string_agg(name, '|' order by name), '')) from storage.objects where bucket_id = 'care-home-files')
union all select 'facility columns', (select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'facility')
union all select 'facility rows / md5 of rows', (select count(*) || ' / ' || md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text), '')) from public.facility t)
union all select 'admin_certificate columns / certificate_file_url present', (select count(*) || ' / ' || bool_or(column_name = 'certificate_file_url')::text from information_schema.columns where table_schema = 'public' and table_name = 'admin_certificate')
union all select 'trigger functions admin_cert_file_*', (select count(*)::text from pg_proc where pronamespace = 'public'::regnamespace and proname like 'admin\_cert\_file\_%');
