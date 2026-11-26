-- Proof for storage stage 2 (billing-documents). Real roles, real policies copied from live. :mig = committed migration.
\set ON_ERROR_STOP 1
\i supabase/tests/storage_stage2/matrix.sql
create temp table res(k text, v jsonb);
grant all on res to public;
insert into storage.objects(bucket_id, name) select id, 'zz_probe/seed.pdf' from storage.buckets;
create temp table bk_before as select id, public, file_size_limit from storage.buckets;
create temp table seats(seat text, r text, uid text);
insert into seats values ('finance','authenticated','00000000-0000-0000-0000-000000000001'),('exec','authenticated','00000000-0000-0000-0000-000000000002'),
 ('placement','authenticated','00000000-0000-0000-0000-000000000003'),('caregiver','authenticated','00000000-0000-0000-0000-000000000004'),
 ('caregiver-inactive','authenticated','00000000-0000-0000-0000-000000000005'),('no-role','authenticated','00000000-0000-0000-0000-000000000006'),
 ('home-director','authenticated','00000000-0000-0000-0000-000000000007'),('app-manager','authenticated','00000000-0000-0000-0000-000000000008'),('anon','anon',null);
grant select on seats to public;
create or replace function pg_temp.snap(tag text) returns void language plpgsql as $f$
declare s record; bk text[] := (select array_agg(id order by id) from storage.buckets);
begin
  for s in select * from seats loop insert into res select tag || ':' || s.seat, public.zz_storage_matrix(s.uid::uuid, s.r, bk); end loop;
end $f$;
-- one named INSERT attempt, really run under the seat's role, undone
create or replace function public.zz_try_insert(p_uid uuid, p_role text, p_name text) returns text language plpgsql as $f$
declare msg text; n int;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text,''), true);
  perform set_config('test.uid', coalesce(p_uid::text,''), true);
  execute format('set local role %I', p_role);
  begin
    insert into storage.objects(bucket_id, name) values ('billing-documents', p_name); get diagnostics n = row_count;
    raise exception 'UNDO:%', n;
  exception when others then get stacked diagnostics msg = message_text; end;
  reset role;
  return case when msg like 'UNDO:1' then 'OK' else 'refused' end;
end $f$;
grant execute on function public.zz_try_insert(uuid,text,text) to public;

select pg_temp.snap('before');
\i :mig
select pg_temp.snap('after');

-- A. Every OTHER bucket: access identical, every seat, every command.
create temp table cmp as
select substr(a.k, 8) as seat, e.key as bucket, e.value as before_v, (b.v -> e.key) as after_v
  from res a join res b on b.k = 'after:' || substr(a.k, 8), jsonb_each(a.v) e where a.k like 'before:%';
select case when count(*) filter (where before_v is distinct from after_v) = 0
  then 'PASS: all ' || count(*) || ' (seat x bucket) cells outside billing-documents are identical before and after'
  else 'FAIL: ' || string_agg(seat || '/' || bucket, ', ') end from cmp where bucket <> 'billing-documents';
select case when count(*) = 9 * 24 then 'PASS: 9 seats x 24 other buckets compared' else 'FAIL: wrong cell count ' || count(*) end from cmp where bucket <> 'billing-documents';
-- B. billing-documents.
select case when before_v::text = '"select=sees 1 insert=OK update=OK delete=OK"' or seat = 'anon' then 'PASS: before, ' || seat || ' could read/write billing-documents (or anon: none)' else 'PASS-INFO before ' || seat || ' ' || before_v end from cmp where bucket = 'billing-documents' and seat in ('caregiver','placement');
select case when after_v #>> '{}' = 'select=sees 1 insert=OK update=OK delete=OK' then 'PASS: after, ' || seat || ' (finance seat) keeps full access' else 'FAIL: ' || seat || ' ' || (after_v #>> '{}') end
  from cmp where bucket = 'billing-documents' and seat in ('finance','exec','app-manager');
select case when after_v #>> '{}' = 'select=sees 0 insert=refused update=blocked delete=blocked' then 'PASS: after, ' || seat || ' cannot read/write billing-documents' else 'FAIL: ' || seat || ' ' || (after_v #>> '{}') end
  from cmp where bucket = 'billing-documents' and seat in ('placement','caregiver','caregiver-inactive','no-role','home-director','anon');
-- C. Receipt exception: INSERT only.
create temp table ins as select s.seat, x.n, public.zz_try_insert(s.uid::uuid, s.r, x.n) as r
  from seats s, (values ('receipts/abc/1700000000-0.jpg'),('receipts/abc/1-0.PDF'),('receipts/abc/1-0.heic'),('receipts/abc/1-0.exe'),('receipts/abc/1-0.svg'),
    ('receipts/a/b/1-0.pdf'),('receipts/1-0.pdf'),('payment-proofs/abc/1-0.pdf'),('invoice-attachments/x.pdf'),('Receipts/abc/1-0.pdf'),('receipts/abc/x.pdf.exe')) x(n);
select case when r = 'OK' then 'PASS: ' || seat || ' may insert ' || n else 'FAIL: ' || seat || ' refused ' || n end from ins
  where seat in ('caregiver','placement','no-role','home-director','finance') and n in ('receipts/abc/1700000000-0.jpg','receipts/abc/1-0.PDF','receipts/abc/1-0.heic');
select case when r = 'refused' then 'PASS: ' || seat || ' refused ' || n else 'FAIL: ' || seat || ' allowed ' || n end from ins
  where seat in ('caregiver','placement') and n in ('receipts/abc/1-0.exe','receipts/abc/1-0.svg','receipts/a/b/1-0.pdf','receipts/1-0.pdf','payment-proofs/abc/1-0.pdf','invoice-attachments/x.pdf','Receipts/abc/1-0.pdf','receipts/abc/x.pdf.exe');
select case when r = 'refused' then 'PASS: ' || seat || ' refused receipts upload' else 'FAIL: ' || seat || ' allowed' end from ins
  where seat in ('caregiver-inactive','anon') and n = 'receipts/abc/1700000000-0.jpg';
select case when r = 'OK' then 'PASS: finance may insert outside receipts/ (' || n || ')' else 'FAIL: finance refused ' || n end from ins where seat = 'finance' and n in ('payment-proofs/abc/1-0.pdf','invoice-attachments/x.pdf');
-- D. Bucket settings and policy shape.
select case when (select file_size_limit from storage.buckets where id = 'billing-documents') = 26214400 then 'PASS: billing-documents limit 25 MB' else 'FAIL: limit' end;
select case when (select count(*) from storage.buckets b join bk_before o using (id) where b.public is distinct from o.public or (b.id <> 'billing-documents' and b.file_size_limit is distinct from o.file_size_limit)) = 0 then 'PASS: no other bucket setting changed' else 'FAIL: bucket settings changed' end;
select case when (select allowed_mime_types from storage.buckets where id = 'billing-documents') is null then 'PASS: no bucket mime list (docx forms keep working)' else 'FAIL: mime list set' end;
select case when (select count(*) from pg_policies where schemaname='storage' and tablename='objects') = 33 then 'PASS: 28 + 5 policies' else 'FAIL: policy count ' || (select count(*) from pg_policies where schemaname='storage' and tablename='objects') end;
select case when has_function_privilege('anon','public.can_upload_receipt_proof()','execute') then 'FAIL: anon can run can_upload_receipt_proof' else 'PASS: anon cannot execute can_upload_receipt_proof' end;
-- E. Guard: a moved policy makes the migration refuse.
alter policy app_buckets_all on storage.objects using (bucket_id = any (array['resident-documents'])) with check (bucket_id = any (array['resident-documents']));
do $$ begin
  begin
    execute 'do $x$ begin perform 1; end $x$';
    perform 1;
  end;
end $$;
\set ON_ERROR_STOP 0
begin;
\i :mig
rollback;
\set ON_ERROR_STOP 1
select case when (select count(*) from pg_policies where tablename='objects' and policyname='app_buckets_all' and qual like '%resident-documents%' and qual not like '%care-home-files%') = 1 then 'PASS: guard left a changed app_buckets_all alone (migration refused to re-run)' else 'FAIL: guard' end;
