-- Remove two staff_sensitive_document rows whose stored file is a 98-byte
-- storage error body, not the document (owner approved 2026-12-17).
-- The real files still exist elsewhere and will be locked again through the
-- normal PIN-locked upload route. Guarded: exact ids, and each row is deleted
-- only while it still has size_bytes = 98 and doc_type = 'photo_id'.
-- The two 98-byte storage objects stay in place (storage objects are not
-- deleted from SQL); nothing references them once the rows are gone.
do $$
declare
  v_n int;
begin
  delete from public.staff_sensitive_document
   where id in ('6b4bc914-4fbe-4426-9127-92ca64b9594e',
                'cd52bbcc-d55d-4e1b-8115-9be2bc345a57')
     and doc_type = 'photo_id'
     and size_bytes = 98;
  get diagnostics v_n = row_count;
  raise notice 'removed % bad staff ID lock row(s)', v_n;
exception when others then
  raise warning 'remove_two_bad_staff_id_locks skipped: %', sqlerrm;
end $$;
