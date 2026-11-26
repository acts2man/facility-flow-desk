-- Rollback for 20261126014500_storage_stage2_billing_documents_policies.sql. Run by hand; not in migrations.
drop policy if exists billing_documents_finance_select on storage.objects;
drop policy if exists billing_documents_finance_insert on storage.objects;
drop policy if exists billing_documents_finance_update on storage.objects;
drop policy if exists billing_documents_finance_delete on storage.objects;
drop policy if exists billing_documents_receipt_insert on storage.objects;
alter policy app_buckets_all on storage.objects
  using (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','billing-documents','ivr-audio','call-recordings']))
  with check (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','billing-documents','ivr-audio','call-recordings']));
update storage.buckets set file_size_limit = null where id = 'billing-documents';
drop function if exists public.can_upload_receipt_proof();
