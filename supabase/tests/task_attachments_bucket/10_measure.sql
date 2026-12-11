-- Measure the OLD buckets for every seat (insert / select / update / delete + the two lock functions). Run before the migration, after it,
-- and after the rollback: the three snapshots must be IDENTICAL. psql -v phase=before|after|rolled_back
\set ON_ERROR_STOP 1
select set_config('proof.phase', :'phase', false) \gset
do $m$
declare s record; b text; ph text := current_setting('proof.phase');
begin
  for s in select * from (values
      ('executive_director','00000000-0000-0000-0000-000000000001','authenticated'), ('home_director','00000000-0000-0000-0000-000000000002','authenticated'),
      ('caregiver_assignee','00000000-0000-0000-0000-000000000003','authenticated'), ('caregiver_other','00000000-0000-0000-0000-000000000004','authenticated'),
      ('rsc','00000000-0000-0000-0000-000000000005','authenticated'), ('overseer','00000000-0000-0000-0000-000000000021','authenticated'),
      ('overseer_2','00000000-0000-0000-0000-000000000022','authenticated'), ('anon',null,'anon'), ('service_role',null,'service_role')) v(seat, uid, rl) loop
    perform public.as_seat(s.uid, s.rl);
    foreach b in array array['care-home-files','resident-documents','discharge-paperwork','resident-photos','facility-documents','walkthrough-photos'] loop
      insert into public.snap values (ph, s.seat, b || ':insert', public.probe(format('insert into storage.objects(bucket_id,name) values (%L,%L) returning id', b, 'probe/x.pdf')));
      insert into public.snap values (ph, s.seat, b || ':select', public.cnt(format('select count(*) from storage.objects where bucket_id=%L', b)));
      insert into public.snap values (ph, s.seat, b || ':update', public.probe(format('update storage.objects set name = name where bucket_id=%L', b)));
      insert into public.snap values (ph, s.seat, b || ':delete', public.probe(format('delete from storage.objects where bucket_id=%L', b)));
    end loop;
    reset role;
  end loop;
  -- the two lock functions, every old bucket, a path with a resident-looking folder
  foreach b in array array['care-home-files','resident-documents','discharge-paperwork','resident-photos','facility-documents','walkthrough-photos','facility-images','something-else'] loop
    insert into public.snap values (ph, 'fn', b || ':can_add', public.overseer_can_add_object(b, 'a/b.pdf')::text);
    insert into public.snap values (ph, 'fn', b || ':can_read', public.overseer_can_read_object(b, 'a/b.pdf')::text);
  end loop;
end $m$;

-- fingerprints of the two lock-function bodies. norm_md5 = the body with the ONE task-attachments line taken out, so the migration's body
-- can be compared with the body that was there before it (the "only one new line" claim).
create table if not exists public.bodies (phase text, fn text, md5 text, norm_md5 text);
insert into public.bodies
select :'phase', proname, md5(prosrc), md5(regexp_replace(prosrc, E'\n[^\n]*when p_bucket = \'task-attachments\'[^\n]*', '', 'g'))
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('overseer_can_read_object', 'overseer_can_add_object');
