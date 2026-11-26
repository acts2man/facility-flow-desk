-- Storage stage 1: make three EMPTY public buckets private.
--
-- WHAT. call-recordings, resident-consent and care-home-activity are public buckets (anyone with a file's URL can open it,
-- no login needed). Live on 2026-11-25 (Pacific) none holds a file and nothing in src/ or supabase/functions reads them
-- through a public URL, so flipping them cannot break a link. After this change a file put there later needs a login (or a
-- signed link) to open. ivr-audio is NOT touched: it stays public until Telnyx is checked.
--
-- WHO CAN READ / WRITE AFTER. Unchanged for signed-in users: policy app_buckets_all still lets any signed-in login
-- read and write these three buckets through the API (tightening that is a later stage). The only change is that an
-- anonymous (signed-out) caller can no longer open a file by its public URL.
--
-- Touches only storage.buckets.public for three ids. No policy, no object, no other bucket.
-- Rollback: supabase/rollbacks/20261126014000_rollback_storage_stage1_private_empty_buckets.sql

do $$
declare v_files bigint;
begin
  select count(*) into v_files from storage.objects
   where bucket_id in ('call-recordings', 'resident-consent', 'care-home-activity');
  if v_files > 0 then
    raise notice 'storage stage 1: % file(s) now exist in the three buckets; their public links stop working', v_files;
  end if;
end $$;

update storage.buckets
   set public = false
 where id in ('call-recordings', 'resident-consent', 'care-home-activity')
   and public;
