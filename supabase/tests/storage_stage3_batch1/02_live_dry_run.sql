-- LIVE DRY RUN for storage stage 3 batch 1: applies the migration inside one DO block that ALWAYS ends in RAISE EXCEPTION, so
-- nothing persists. Build the single statement: node scripts/storage-stage3-batch1-live-dry-run.mjs
-- NOT RUN as part of preparing the pull request. Run only on the owner's go.
-- Output: bucket visibility before/after, the kb-images policy names before/after, file counts. No names or values.
do $dry$
declare v_before text; v_after text; v_pol_before text; v_pol_after text; v_files bigint; v_n_before int; v_n_after int;
begin
  select string_agg(id || '=' || public, ', ' order by id) into v_before from storage.buckets where id in ('ivr-audio','facility-images','kb-images','user-profile-photos');
  select string_agg(policyname || '(' || roles::text || ')', ', ' order by policyname) into v_pol_before from pg_policies where schemaname = 'storage' and tablename = 'objects' and qual like '%kb-images%' and cmd = 'SELECT';
  select count(*) into v_n_before from pg_policies where schemaname = 'storage' and tablename = 'objects';
  select count(*) into v_files from storage.objects where bucket_id in ('ivr-audio','facility-images','kb-images','user-profile-photos');
  execute $mig$
{{MIGRATION}}
  $mig$;
  select string_agg(id || '=' || public, ', ' order by id) into v_after from storage.buckets where id in ('ivr-audio','facility-images','kb-images','user-profile-photos');
  select string_agg(policyname || '(' || roles::text || ')', ', ' order by policyname) into v_pol_after from pg_policies where schemaname = 'storage' and tablename = 'objects' and qual like '%kb-images%' and cmd = 'SELECT';
  select count(*) into v_n_after from pg_policies where schemaname = 'storage' and tablename = 'objects';
  raise exception E'DRY RUN (rolled back, nothing persisted):\nbefore: %\nafter:  %\nkb-images SELECT policy before: %\nkb-images SELECT policy after:  %\nfiles in the four buckets: %\npublic buckets after: %\nstorage.objects policies before/after: %/%',
    v_before, v_after, v_pol_before, v_pol_after, v_files, (select count(*) from storage.buckets where public), v_n_before, v_n_after;
end
$dry$;
