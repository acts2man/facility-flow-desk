-- LIVE DRY RUN, storage stage 2: applies the migration in one DO block that ALWAYS ends in RAISE EXCEPTION (rolled back).
-- Build: node scripts/storage-stage2-live-dry-run.mjs. Output: policy lists before/after, no names or values.
do $dry$
declare v_b text; v_a text; v_pb int; v_pa int;
begin
  select pg_get_expr(polqual, polrelid) into v_b from pg_policy where polrelid='storage.objects'::regclass and polname='app_buckets_all';
  select count(*) into v_pb from pg_policies where schemaname='storage' and tablename='objects';
  execute $mig$
{{MIGRATION}}
  $mig$;
  select pg_get_expr(polqual, polrelid) into v_a from pg_policy where polrelid='storage.objects'::regclass and polname='app_buckets_all';
  select count(*) into v_pa from pg_policies where schemaname='storage' and tablename='objects';
  raise exception E'DRY RUN (rolled back, nothing persisted):\napp_buckets_all before has billing-documents: %\nafter has billing-documents: %\npolicies before/after: %/%\nbilling-documents size limit after: %\nfunction can_upload_receipt_proof exists: %',
    v_b like '%billing-documents%', v_a like '%billing-documents%', v_pb, v_pa,
    (select file_size_limit from storage.buckets where id='billing-documents'), to_regprocedure('public.can_upload_receipt_proof()') is not null;
end
$dry$;
