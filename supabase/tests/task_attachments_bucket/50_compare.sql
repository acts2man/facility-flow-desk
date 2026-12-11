\set ON_ERROR_STOP 1
-- the OLD buckets must answer identically before, after the migration and after the rollback, for every seat
select public.chk('compare', 'old buckets, every seat: before == after the migration',
  not exists ((select seat, probe, result from public.snap where phase = 'before' except select seat, probe, result from public.snap where phase = 'after')
              union all (select seat, probe, result from public.snap where phase = 'after' except select seat, probe, result from public.snap where phase = 'before')),
  (select count(*)::text || ' probes' from public.snap where phase = 'before'));
select public.chk('compare', 'old buckets, every seat: before == after the rollback',
  not exists ((select seat, probe, result from public.snap where phase = 'before' except select seat, probe, result from public.snap where phase = 'rolled_back')
              union all (select seat, probe, result from public.snap where phase = 'rolled_back' except select seat, probe, result from public.snap where phase = 'before')));
select public.chk('compare', 'the snapshot is not empty and covers the overseer and the non-overseers',
  (select count(*) from public.snap where phase = 'before') > 200 and (select count(distinct seat) from public.snap where phase = 'before') >= 9);
select public.chk('compare', 'lock-function bodies: after the rollback they are exactly what they were before the migration',
  (select count(*) = 2 and bool_and(a.md5 = b.md5) from public.bodies a join public.bodies b on a.fn = b.fn and a.phase = 'rolled_back' and b.phase = 'before'),
  (select string_agg(a.fn || '=' || (a.md5 = b.md5)::text, ' ') from public.bodies a join public.bodies b on a.fn = b.fn and a.phase = 'rolled_back' and b.phase = 'before'));
