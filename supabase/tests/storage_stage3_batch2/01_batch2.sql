-- Proof for storage stage 3, batch 2. :mig is the migration, :rb the rollback. Real roles, real policies (the storage_stage1
-- fixture copies them from live). Nothing here touches live.
-- The fixture is the state BEFORE stage 1. TODAY's live state is built by applying the four real migration files in order
-- (stage 1, stage 2, stage 3 batch 1, stage 3 batch 3 = resident-documents private), so this proof starts from 5 public buckets
-- exactly as live does (read 2026-11-29).
\set ON_ERROR_STOP 1
\i supabase/tests/storage_stage1/matrix.sql
\i supabase/migrations/20261126015200_storage_stage1_private_empty_buckets.sql
\i supabase/migrations/20261126015300_storage_stage2_billing_documents_policies.sql
\i supabase/migrations/20261127172302_storage_stage3_batch1_private_small_buckets.sql
\i supabase/migrations/20261128131137_storage_stage3_batch3_private_resident_documents.sql
create temp table res(k text, v jsonb);
grant all on res to public;
insert into storage.objects(bucket_id, name) select id, 'zz_probe/seed.pdf' from storage.buckets;
create temp table pre as select id, public, file_size_limit from storage.buckets;
create temp table pre_pol as select policyname, cmd, roles::text as r, qual, with_check from pg_policies where schemaname = 'storage' and tablename = 'objects';
create temp table pre_n as select (select count(*) from storage.objects) as objs, (select count(*) from storage.buckets where public) as pubs;

create or replace function pg_temp.snap(tag text) returns void language plpgsql as $f$
declare s record; bk text[] := (select array_agg(id order by id) from storage.buckets);
begin
  for s in select * from (values ('finance','authenticated','00000000-0000-0000-0000-000000000001'),('exec','authenticated','00000000-0000-0000-0000-000000000002'),
     ('placement','authenticated','00000000-0000-0000-0000-000000000003'),('caregiver','authenticated','00000000-0000-0000-0000-000000000004'),
     ('caregiver-inactive','authenticated','00000000-0000-0000-0000-000000000005'),('no-role','authenticated','00000000-0000-0000-0000-000000000006'),
     ('anon','anon',null)) v(seat, r, uid) loop
    insert into res select tag || ':' || s.seat, public.zz_storage_matrix(s.uid::uuid, s.r, bk);
  end loop;
end $f$;

select pg_temp.snap('before');
\i :mig
select pg_temp.snap('after');

-- 0. the starting point is today's live state
select case when (select pubs from pre_n) = 5 and (select array_agg(id order by id) from storage.buckets b where public and id <> all(array['billing-documents'])) = array['care-home-files','communication-attachments','discharge-paperwork','resident-photos']
  then 'PASS: starting state = live (5 public buckets)' else 'FAIL: starting state is not live''s' end;
-- 1. exactly the named bucket(s) changed, and they are private now
select case when (select count(*) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = 1 then 'PASS: exactly 1 bucket(s) changed visibility' else 'FAIL: wrong number of buckets changed' end;
select case when (select array_agg(id order by id) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = array['billing-documents']
  and (select bool_and(not public) from storage.buckets where id = any(array['billing-documents']))
  then 'PASS: billing-documents is now private' else 'FAIL: wrong buckets changed' end;
-- 2. everything else is as it was
select case when (select count(*) from storage.buckets where public) = (select pubs from pre_n) - 1 then 'PASS: public buckets 5 -> 4' else 'FAIL: public count' end;
select case when (select array_agg(id order by id) from storage.buckets where public) = array['care-home-files','communication-attachments','discharge-paperwork','resident-photos'] then 'PASS: the other public buckets are still public, nothing else changed' else 'FAIL: public set is wrong' end;
select case when not exists (select 1 from storage.buckets b join pre using (id) where b.file_size_limit is distinct from pre.file_size_limit) then 'PASS: no file-size limit changed' else 'FAIL: a size limit changed' end;
select case when (select count(*) from storage.objects) = (select objs from pre_n) then 'PASS: no file added or removed' else 'FAIL: objects changed' end;
-- 3. NO policy changed at all
select case when (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects') = (select count(*) from pre_pol)
  and not exists (select 1 from pg_policies p full join pre_pol o using (policyname) where p.schemaname = 'storage' and p.tablename = 'objects'
    and (o.policyname is null or p.cmd is distinct from o.cmd or p.roles::text is distinct from o.r or p.qual is distinct from o.qual or p.with_check is distinct from o.with_check))
  then 'PASS: every storage.objects policy is identical (none created, dropped or changed)' else 'FAIL: a policy changed' end;
select case when not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and ('anon' = any(roles) or 'public' = any(roles)))
  then 'PASS: no anonymous or public policy exists on storage.objects' else 'FAIL: an anon/public policy exists' end;
-- 4. real-role access, every signed-in seat: identical before and after, for ALL buckets
select 'PASS: ' || substr(a.k, 8) || ' access identical before and after (all ' || (select count(*) from jsonb_object_keys(a.v)) || ' buckets)'
  from res a join res b on b.k = 'after:' || substr(a.k, 8) and b.v = a.v where a.k like 'before:%' and a.k <> 'before:anon' union all
select 'FAIL: ' || substr(a.k, 8) || ' access CHANGED' from res a join res b on b.k = 'after:' || substr(a.k, 8) and b.v <> a.v where a.k like 'before:%' and a.k <> 'before:anon';
-- 5. signed-out (anon): sees nothing and writes nothing, before and after, in every bucket
select case when (select count(*) from res r, jsonb_each_text(r.v) e where r.k in ('before:anon', 'after:anon') and e.value not like 'select=sees 0%') = 0
  then 'PASS: signed-out caller sees nothing in any bucket, before or after' else 'FAIL: anon sees something' end;
select case when (select count(*) from res r, jsonb_each_text(r.v) e where r.k = 'after:anon' and (e.value ~ 'insert=OK' or e.value ~ 'update=OK' or e.value ~ 'delete=OK')) = 0
  then 'PASS: signed-out caller can write nothing, anywhere' else 'FAIL: anon can write' end;
-- 6. what the changed bucket(s) still allow, spelled out per seat
select case when (select v ->> 'billing-documents' from res where k = 'after:finance') like 'select=sees 1%insert=OK%'
  and (select v ->> 'billing-documents' from res where k = 'after:exec') like 'select=sees 1%'
  then 'PASS: finance and executive seats still read and write billing-documents' else 'FAIL: finance seat lost access' end;
select case when (select v ->> 'billing-documents' from res where k = 'after:placement') like 'select=sees 0%'
  and (select v ->> 'billing-documents' from res where k = 'after:caregiver') like 'select=sees 0%'
  and (select v ->> 'billing-documents' from res where k = 'after:no-role') like 'select=sees 0%'
  then 'PASS: placement agent, caregiver and no-role logins still read nothing in billing-documents (as before)' else 'FAIL: a non-finance seat can read billing-documents' end;
-- 7. idempotent
\i :mig
select case when (select count(*) from storage.buckets where public) = 4 and (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects') = (select count(*) from pre_pol)
  then 'PASS: re-running changes nothing' else 'FAIL: not idempotent' end;
-- 8. rollback restores today's state exactly
\i :rb
select pg_temp.snap('rolled');
select case when (select count(*) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = 0 then 'PASS: rollback restores every bucket to its earlier visibility' else 'FAIL: rollback buckets' end;
select case when not exists (select 1 from res a join res b on b.k = 'rolled:' || substr(a.k, 8) where a.k like 'before:%' and a.v is distinct from b.v) then 'PASS: after rollback every seat sees exactly what it saw before' else 'FAIL: rollback access' end;
