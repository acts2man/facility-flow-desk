-- LIVE DRY RUN for storage stage 3, batch 3: applies the migration inside one DO block that ALWAYS ends in RAISE EXCEPTION, so
-- nothing persists. Build the single statement: node scripts/storage-stage3-batch3-live-dry-run.mjs
-- NOT RUN as part of preparing the pull request. Run only on the owner's go.
-- Output: bucket visibility before/after, the public-bucket count, file counts, the policy count. No names or values.
do $dry$
declare v_before text; v_after text; v_files bigint; v_pol_before int; v_pol_after int; v_pub_before int;
begin
  select string_agg(id || '=' || public, ', ' order by id) into v_before from storage.buckets where id in ('resident-documents', 'discharge-paperwork');
  select count(*) into v_pol_before from pg_policies where schemaname = 'storage' and tablename = 'objects';
  select count(*) into v_pub_before from storage.buckets where public;
  select count(*) into v_files from storage.objects where bucket_id in ('resident-documents', 'discharge-paperwork');
  execute $mig$
{{MIGRATION}}
  $mig$;
  select string_agg(id || '=' || public, ', ' order by id) into v_after from storage.buckets where id in ('resident-documents', 'discharge-paperwork');
  select count(*) into v_pol_after from pg_policies where schemaname = 'storage' and tablename = 'objects';
  raise exception E'DRY RUN (rolled back, nothing persisted):\nbefore: %\nafter:  %\nfiles in the bucket(s): %\npublic buckets before/after: %/%\nstorage.objects policies before/after: %/%',
    v_before, v_after, v_files, v_pub_before, (select count(*) from storage.buckets where public), v_pol_before, v_pol_after;
end
$dry$;
