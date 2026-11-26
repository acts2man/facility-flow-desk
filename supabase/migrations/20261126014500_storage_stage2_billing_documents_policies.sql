-- Storage stage 2: billing-documents, who may read and write.
--
-- WHY. Policy app_buckets_all gives ANY signed-in login full read/write/delete on 11 buckets, billing-documents among
-- them (1,630 invoices, payment proofs, receipts, collection letters). A caregiver could list and open every one.
--
-- WHAT. (1) billing-documents is removed from app_buckets_all; the other 10 buckets in that policy keep EXACTLY
-- today's behaviour (this file asserts the policy lists the expected 11 before touching it, and fails loudly if a
-- concurrent change moved it). (2) billing-documents gets one policy per command for can_use_billing_money_tables()
-- (finance seats). (3) Receipt exception: any ACTIVE signed-in login may INSERT, and only INSERT, a file at
-- receipts/<id>/<file>.(jpg|jpeg|png|webp|heic|heif|gif|pdf), so /submit-receipt/:token keeps working for non-finance
-- submitters. No read, update or delete for them. (4) The bucket gets a 25 MB file limit (largest file today: 11 MB).
-- Bucket-level allowed_mime_types is NOT set: finance forms accept .doc/.docx here.
--
-- WHO CAN READ / WRITE AFTER, THROUGH THE APP (the Storage API: list, open by signed link, replace, delete).
-- List/open/replace/delete: finance seats only (can_use_billing_money_tables()). Insert: finance seats anywhere in the
-- bucket; any active login under receipts/<anything>/<file> with an allowed file type (write-only, no read).
-- NOT CLOSED HERE: the bucket is still PUBLIC, so reads by public link stay open to anyone who has a file's direct
-- link, signed out, until Stage 3 makes the bucket private. A public bucket's links ignore these policies.
-- Seats that lose upload: placement agents / limited viewers using "Invoice attachments" on a resident's Billing tab;
-- inactive logins can no longer upload receipts. Rollback: supabase/rollbacks/20261126014500_rollback_...sql

-- 1. Active-login test for the receipt exception (definer so it can read user_profile whatever the caller's RLS).
create or replace function public.can_upload_receipt_proof()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.user_profile up where up.id = auth.uid() and coalesce(up.is_active, false));
$$;
revoke all on function public.can_upload_receipt_proof() from public, anon;
grant execute on function public.can_upload_receipt_proof() to authenticated, service_role;

-- 2. Rewrite app_buckets_all without billing-documents, guarded.
do $$
declare
  v_expected text[] := array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','billing-documents','ivr-audio','call-recordings'];
  v_qual text; v_check text; v_found text[];
begin
  select pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) into v_qual, v_check
    from pg_policy p where p.polrelid = 'storage.objects'::regclass and p.polname = 'app_buckets_all';
  if v_qual is null then raise exception 'app_buckets_all not found; refusing to guess'; end if;
  select array_agg(m[1] order by m[1]) into v_found from regexp_matches(v_qual, '''([a-z-]+)''::text', 'g') m;
  if v_found is distinct from (select array_agg(x order by x) from unnest(v_expected) x) then
    raise exception 'app_buckets_all lists % but this migration expects %; review before applying', v_found, v_expected;
  end if;
  if v_check is distinct from v_qual then raise exception 'app_buckets_all USING and WITH CHECK differ; review before applying'; end if;
end $$;

alter policy app_buckets_all on storage.objects
  using (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']))
  with check (bucket_id = any (array['resident-documents','care-home-files','discharge-paperwork','care-home-activity','resident-photos','resident-consent','facility-images','facility-documents','ivr-audio','call-recordings']));

-- 3. billing-documents: finance seats, one policy per command.
drop policy if exists billing_documents_finance_select on storage.objects;
drop policy if exists billing_documents_finance_insert on storage.objects;
drop policy if exists billing_documents_finance_update on storage.objects;
drop policy if exists billing_documents_finance_delete on storage.objects;
drop policy if exists billing_documents_receipt_insert on storage.objects;
create policy billing_documents_finance_select on storage.objects for select to authenticated
  using (bucket_id = 'billing-documents' and (select public.can_use_billing_money_tables()));
create policy billing_documents_finance_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'billing-documents' and (select public.can_use_billing_money_tables()));
create policy billing_documents_finance_update on storage.objects for update to authenticated
  using (bucket_id = 'billing-documents' and (select public.can_use_billing_money_tables()))
  with check (bucket_id = 'billing-documents' and (select public.can_use_billing_money_tables()));
create policy billing_documents_finance_delete on storage.objects for delete to authenticated
  using (bucket_id = 'billing-documents' and (select public.can_use_billing_money_tables()));

-- 4. Receipt exception: INSERT only, one folder level, images + pdf.
create policy billing_documents_receipt_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'billing-documents'
    and name ~ '^receipts/[^/]+/[^/]+$'
    and lower(name) ~ '\.(jpe?g|png|webp|heic|heif|gif|pdf)$'
    and (select public.can_upload_receipt_proof()));

-- 5. Size limit (bucket-wide; largest existing file 11 MB).
update storage.buckets set file_size_limit = 26214400 where id = 'billing-documents';
