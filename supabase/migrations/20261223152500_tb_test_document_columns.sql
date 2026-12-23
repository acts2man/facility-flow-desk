-- TB test card: the scanned document for each test (Renew + Upload). Additive, nullable; same row policies as before
-- (can_open_resident_records()), no new grant.
alter table public.tb_test_record add column if not exists document_url text;
alter table public.tb_test_record add column if not exists document_id text;
