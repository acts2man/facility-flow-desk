-- part 5: after the migration text, with NO cover row: every probe must equal the baseline
do $a$
#variable_conflict use_column
declare r record; v text; n int := 0;
begin
  perform pg_temp.run_probes('nocover'); perform pg_temp.run_gen('nocover');
  v := pg_temp.diffs('nocover');
  perform pg_temp.ck('after migration, no cover row: every probe for every seat equals the baseline', v = '', v);
  v := pg_temp.diffs('nocover'); -- generators are seat GEN
  perform pg_temp.ck('after migration, no cover row: the four task makers (dry run) give identical output', not exists (select 1 from pg_temp.pr_t s join pg_temp.pr_t b on b.stage='before' and b.seat=s.seat and b.k=s.k where s.stage='nocover' and s.seat='GEN' and s.v is distinct from b.v));
  perform pg_temp.ck('the task makers answered (not just errored the same way): ' || (select string_agg(k || '=' || left(v, 12), ' ') from pg_temp.pr_t where stage='before' and seat='GEN'),
     not exists (select 1 from pg_temp.pr_t where stage='before' and seat='GEN' and v like 'ERR:%'), (select string_agg(k || '=' || v, ' ') from pg_temp.pr_t where stage='before' and seat='GEN' and v like 'ERR:%'));
  -- untouched functions and the access table
  for r in select k, v from pg_temp.snap where tag='before' and k like 'fn:%' loop
    insert into pg_temp.snap select 'after', r.k, md5(prosrc) || ' ' || coalesce(proacl::text, 'null') || ' ' || proowner::regrole::text from pg_proc where pronamespace='public'::regnamespace and 'fn:' || proname = r.k;
  end loop;
  for r in select b.k, b.v bv, a.v av from pg_temp.snap b join pg_temp.snap a on a.tag='after' and a.k=b.k where b.tag='before' and b.k in
      ('fn:medication_access_level','fn:can_see_task','fn:overseer__is_overseer','fn:overseer__my_homes','fn:overseer_lock_applies','fn:overseer__role','fn:overseer__is_leadership') loop
    perform pg_temp.ck(r.k || ' is byte-for-byte unchanged (body, grants, owner)', r.bv = r.av, r.bv || ' -> ' || r.av);
  end loop;
  insert into pg_temp.snap select 'after', 'ufa', coalesce(md5(string_agg(coalesce(user_id::text, '') || '|' || coalesce(user_email, '') || '|' || coalesce(facility_id::text, ''), ',' order by user_id, user_email, facility_id)), '') || ':' || count(*) from public.user_facility_access;
  perform pg_temp.ck('user_facility_access is unchanged', (select v from pg_temp.snap where tag='before' and k='ufa') = (select v from pg_temp.snap where tag='after' and k='ufa'));
  -- the five edited functions: reverse the one substitution and compare with the live md5 read before
  for r in select f from (values ('overseer__home_ok'), ('overseer_can_access_resident'), ('overseer_portal_my_access'), ('overseer_schedule_homes'), ('overseer_today')) t(f) loop
    select md5(replace(p.prosrc, 'overseer__work_homes()', 'overseer__my_homes()')) into v from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = r.f;
    perform pg_temp.ck(r.f || ': with the one substitution reversed, the body equals the live body read before', v = split_part((select b.v from pg_temp.snap b where b.tag='before' and b.k='fn:' || r.f), ' ', 1), v);
    perform pg_temp.ck(r.f || ': still no execute for anon/public', not has_function_privilege('anon', p.oid, 'execute'), null) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = r.f;
  end loop;
  perform pg_temp.ck('helpers are not executable by authenticated or anon', not has_function_privilege('authenticated', 'public.overseer__work_homes()', 'execute') and not has_function_privilege('anon', 'public.overseer__work_homes()', 'execute')
     and not has_function_privilege('authenticated', 'public.overseer__cover_homes()', 'execute') and not has_function_privilege('authenticated', 'public.overseer__own_homes_of(uuid)', 'execute'));
  perform pg_temp.ck('the two cover RPCs: authenticated yes, anon no', has_function_privilege('authenticated', 'public.overseer_cover_set(uuid,uuid,date,date,text,boolean)', 'execute') and has_function_privilege('authenticated', 'public.overseer_cover_end(uuid,boolean)', 'execute')
     and not has_function_privilege('anon', 'public.overseer_cover_set(uuid,uuid,date,date,text,boolean)', 'execute') and not has_function_privilege('anon', 'public.overseer_cover_end(uuid,boolean)', 'execute'));
  perform pg_temp.ck('overseer_cover: RLS on, anon no privilege, authenticated select only', (select relrowsecurity from pg_class where oid='public.overseer_cover'::regclass)
     and not has_table_privilege('anon', 'public.overseer_cover', 'select') and has_table_privilege('authenticated', 'public.overseer_cover', 'select')
     and not has_table_privilege('authenticated', 'public.overseer_cover', 'insert') and not has_table_privilege('authenticated', 'public.overseer_cover', 'update') and not has_table_privilege('authenticated', 'public.overseer_cover', 'delete'));
end $a$;
