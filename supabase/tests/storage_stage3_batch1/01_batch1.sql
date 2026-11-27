-- Proof for storage stage 3, batch 1. :mig is the migration, :rb the rollback. Real roles, real policies (the storage_stage1
-- fixture copies them from live). Nothing here touches live.
-- The fixture is the state BEFORE stage 1, so first apply stage 1's effect (three empty buckets private) to model today's
-- live state (10 public buckets), then prove batch 1 on top of it.
\set ON_ERROR_STOP 1
\i supabase/tests/storage_stage1/matrix.sql
create temp table res(k text, v jsonb);
insert into storage.objects(bucket_id, name) select id, 'zz_probe/seed.pdf' from storage.buckets;
update storage.buckets set public = false where id in ('call-recordings', 'resident-consent', 'care-home-activity');
create temp table pre as select id, public from storage.buckets;
create temp table pre_pol as select policyname, cmd, roles::text as r, qual from pg_policies where schemaname = 'storage' and tablename = 'objects';
create temp table pre_n as select (select count(*) from storage.objects) as objs, (select count(*) from storage.buckets where public) as pubs;
grant all on res to public;

create or replace function pg_temp.snap(tag text) returns void language plpgsql as $f$
declare s record; bk text[] := array['facility-images', 'ivr-audio', 'kb-images', 'user-profile-photos', 'resident-documents'];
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

-- 1. exactly the four buckets changed, and they are private now
select case when (select count(*) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = 4 then 'PASS: exactly 4 buckets changed visibility' else 'FAIL: wrong number of buckets changed' end;
select case when (select array_agg(id order by id) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = array['facility-images','ivr-audio','kb-images','user-profile-photos']
  and (select bool_and(not public) from storage.buckets where id in ('facility-images','ivr-audio','kb-images','user-profile-photos'))
  then 'PASS: facility-images, ivr-audio, kb-images, user-profile-photos are now private' else 'FAIL: wrong buckets changed' end;
-- 2. everything else is as it was
select case when (select array_agg(id order by id) from storage.buckets where public) = array['billing-documents','care-home-files','communication-attachments','discharge-paperwork','resident-documents','resident-photos']
  then 'PASS: the other six public buckets are still public, nothing else changed' else 'FAIL: public set is wrong' end;
select case when (select count(*) from storage.buckets where public) = (select pubs from pre_n) - 4 then 'PASS: public buckets 10 -> 6' else 'FAIL: public count' end;
select case when (select count(*) from storage.objects) = (select objs from pre_n) then 'PASS: no file added or removed' else 'FAIL: objects changed' end;
-- 3. policies: only the kb-images signed-out read policy was swapped
select case when (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects') = (select count(*) from pre_pol) then 'PASS: policy count unchanged (one dropped, one added)' else 'FAIL: policy count changed' end;
select case when (select array_agg(policyname::text order by policyname::text) from pre_pol p where not exists (select 1 from pg_policies q where q.schemaname = 'storage' and q.tablename = 'objects' and q.policyname = p.policyname)) = array['kb_images_public_read']
  and (select array_agg(policyname::text order by policyname::text) from pg_policies q where q.schemaname = 'storage' and q.tablename = 'objects' and not exists (select 1 from pre_pol p where p.policyname = q.policyname)) = array['kb_images_authenticated_read']
  then 'PASS: only kb_images_public_read removed and kb_images_authenticated_read added' else 'FAIL: wrong policies changed' end;
select case when exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'kb_images_authenticated_read'
   and cmd = 'SELECT' and roles = '{authenticated}' and qual like '%kb-images%') then 'PASS: new kb-images read policy is SELECT, authenticated only' else 'FAIL: new policy shape' end;
select case when not exists (select 1 from pg_policies p join pre_pol o using (policyname) where p.schemaname = 'storage' and p.tablename = 'objects'
   and (p.cmd is distinct from o.cmd or p.roles::text is distinct from o.r or p.qual is distinct from o.qual)) then 'PASS: every other policy identical' else 'FAIL: another policy changed' end;
-- 4. real-role access, signed-in seats: identical before and after for all five buckets
select 'PASS: ' || substr(a.k, 8) || ' access identical before and after (all ' || (select count(*) from jsonb_object_keys(a.v)) || ' buckets)'
  from res a join res b on b.k = 'after:' || substr(a.k, 8) and b.v = a.v where a.k like 'before:%' and a.k <> 'before:anon' union all
select 'FAIL: ' || substr(a.k, 8) || ' access CHANGED' from res a join res b on b.k = 'after:' || substr(a.k, 8) and b.v <> a.v where a.k like 'before:%' and a.k <> 'before:anon';
-- 5. signed-out (anon): could read kb-images before, cannot after; no other bucket ever readable
select case when (select v ->> 'kb-images' from res where k = 'before:anon') like 'select=sees 1%'
  and (select v ->> 'kb-images' from res where k = 'after:anon') like 'select=sees 0%'
  then 'PASS: signed-out caller could see kb-images files before and sees none after' else 'FAIL: anon kb-images' end;
select case when (select count(*) from res r, jsonb_each_text(r.v) e where r.k in ('before:anon', 'after:anon') and e.key <> 'kb-images' and e.value not like 'select=sees 0%') = 0
  then 'PASS: signed-out caller sees nothing in the other four buckets, before or after' else 'FAIL: anon sees another bucket' end;
select case when (select count(*) from res r, jsonb_each_text(r.v) e where r.k = 'after:anon' and (e.value ~ 'insert=OK' or e.value ~ 'update=OK' or e.value ~ 'delete=OK')) = 0
  then 'PASS: signed-out caller can write nothing, anywhere' else 'FAIL: anon can write' end;
-- 6. signed-in logins keep exactly what they had in kb-images (read), writes still need the leadership predicate
select case when (select v ->> 'kb-images' from res where k = 'after:caregiver') like 'select=sees 1%'
  and (select v ->> 'kb-images' from res where k = 'after:exec') like 'select=sees 1%insert=OK%'
  and (select v ->> 'kb-images' from res where k = 'after:caregiver') like '%insert=refused%'
  then 'PASS: signed-in login still reads kb-images; only leadership writes' else 'FAIL: kb-images signed-in access' end;
-- 7. idempotent
\i :mig
select case when (select count(*) from storage.buckets where public) = 6 and (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects') = (select count(*) from pre_pol)
  and exists (select 1 from pg_policies where policyname = 'kb_images_authenticated_read') and not exists (select 1 from pg_policies where policyname = 'kb_images_public_read')
  then 'PASS: re-running changes nothing' else 'FAIL: not idempotent' end;
-- 8. rollback restores today's state exactly
\i :rb
select pg_temp.snap('rolled');
select case when (select count(*) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = 0 then 'PASS: rollback restores every bucket to its earlier visibility' else 'FAIL: rollback buckets' end;
select case when exists (select 1 from pg_policies p join pre_pol o using (policyname) where p.policyname = 'kb_images_public_read' and p.cmd = o.cmd and p.roles::text = o.r and p.qual = o.qual)
  and not exists (select 1 from pg_policies where policyname = 'kb_images_authenticated_read')
  and (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects') = (select count(*) from pre_pol)
  then 'PASS: rollback restores kb_images_public_read exactly and removes the new policy' else 'FAIL: rollback policy' end;
select case when (select v ->> 'kb-images' from res where k = 'rolled:anon') like 'select=sees 1%' then 'PASS: after rollback signed-out callers can read kb-images again' else 'FAIL: rollback anon' end;
