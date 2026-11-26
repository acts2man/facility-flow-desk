-- Proof for storage stage 1. :mig is the committed migration file. Everything is real roles, real policies (copied from live).
\set ON_ERROR_STOP 1
\i supabase/tests/storage_stage1/matrix.sql
create temp table res(k text, v jsonb);
-- one seed row per bucket, as owner
insert into storage.objects(bucket_id, name) select id, 'zz_probe/seed.pdf' from storage.buckets;
create temp table pre as select id, public from storage.buckets;
grant all on res to public;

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

select case when (select count(*) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = 3 then 'PASS: exactly 3 buckets changed visibility' else 'FAIL: wrong number of buckets changed' end;
select case when (select array_agg(id order by id) from storage.buckets b join pre using (id) where b.public is distinct from pre.public) = array['call-recordings','care-home-activity','resident-consent']
  and (select bool_and(not public) from storage.buckets where id in ('call-recordings','care-home-activity','resident-consent'))
  then 'PASS: the three named buckets are now private' else 'FAIL: wrong buckets changed' end;
select case when (select public from storage.buckets where id = 'ivr-audio') then 'PASS: ivr-audio still public' else 'FAIL: ivr-audio changed' end;
select case when (select count(*) from storage.buckets where public) = 10 then 'PASS: 10 buckets remain public (13 - 3)' else 'FAIL: public count' end;
select case when (select count(*) from pg_policies where schemaname='storage' and tablename='objects') = 28 then 'PASS: all 28 storage policies untouched' else 'FAIL: policy count' end;
select case when (select count(*) from storage.objects) = (select count(*) from storage.buckets) then 'PASS: no object added or removed' else 'FAIL: objects changed' end;
-- real-role access, every bucket, every seat: identical before and after
select 'PASS: ' || a.k || ' access identical before and after (all ' || (select count(*) from jsonb_object_keys(a.v)) || ' buckets)'
  from res a join res b on b.k = 'after:' || substr(a.k, 8) and b.v = a.v where a.k like 'before:%' union all
select 'FAIL: ' || a.k || ' access CHANGED ' from res a join res b on b.k = 'after:' || substr(a.k, 8) and b.v <> a.v where a.k like 'before:%';
select 'INFO ' || k || ' call-recordings=' || (v ->> 'call-recordings') from res where k like 'after:%' order by k;
-- migration is idempotent
\i :mig
select case when (select count(*) from storage.buckets where public) = 10 then 'PASS: re-running changes nothing' else 'FAIL: not idempotent' end;
-- rollback restores
\i supabase/rollbacks/20261126015200_rollback_storage_stage1_private_empty_buckets.sql
select case when (select count(*) from storage.buckets where public) = 13 then 'PASS: rollback restores all 13 public' else 'FAIL: rollback' end;
