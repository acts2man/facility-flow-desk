-- LIVE DRY RUN for storage stage 1: applies the migration inside one DO block that ALWAYS ends in RAISE EXCEPTION, so
-- nothing persists. Build the single statement: node scripts/storage-stage1-live-dry-run.mjs
-- Output: bucket visibility before/after, file counts, policy count. No names, no values.
do $dry$
declare v_before text; v_after text; v_files bigint; v_pol_before int; v_pol_after int;
begin
  select string_agg(id || '=' || public, ', ' order by id) into v_before from storage.buckets where id in ('call-recordings','resident-consent','care-home-activity','ivr-audio');
  select count(*) into v_pol_before from pg_policies where schemaname = 'storage' and tablename = 'objects';
  select count(*) into v_files from storage.objects where bucket_id in ('call-recordings','resident-consent','care-home-activity');
  execute $mig$
{{MIGRATION}}
  $mig$;
  select string_agg(id || '=' || public, ', ' order by id) into v_after from storage.buckets where id in ('call-recordings','resident-consent','care-home-activity','ivr-audio');
  select count(*) into v_pol_after from pg_policies where schemaname = 'storage' and tablename = 'objects';
  raise exception E'DRY RUN (rolled back, nothing persisted):\nbefore: %\nafter:  %\nfiles in the three buckets: %\npublic buckets after: %\nstorage.objects policies before/after: %/%',
    v_before, v_after, v_files, (select count(*) from storage.buckets where public), v_pol_before, v_pol_after;
end
$dry$;
