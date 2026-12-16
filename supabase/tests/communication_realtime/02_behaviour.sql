-- What the migration must and must NOT do. Runs AFTER the migration has been
-- applied twice (the runner does that), so a passing run also proves the
-- re-run guard: a second `alter publication ... add table` would have raised
-- 42710 and the runner would never have reached this file.

\set ON_ERROR_STOP on

do $$
declare
  pass int := 0;
  fail int := 0;
  procedure_note text;

  procedure_check boolean;
begin
  -- helper-free inline assertions: each block raises a NOTICE either way.

  -- 1. The table is now published.
  if exists (select 1 from pg_publication_tables
              where pubname='supabase_realtime' and schemaname='public'
                and tablename='communication_message')
  then pass := pass+1; raise notice 'PASS communication_message is in supabase_realtime';
  else fail := fail+1; raise notice 'FAIL communication_message is NOT in supabase_realtime';
  end if;

  -- 2. Exactly once (the guard did not double-add; a publication cannot hold a
  --    table twice, so this also reads as "membership is sane after 2 applies").
  if (select count(*) from pg_publication_tables
       where pubname='supabase_realtime' and schemaname='public'
         and tablename='communication_message') = 1
  then pass := pass+1; raise notice 'PASS membership appears exactly once after two applies';
  else fail := fail+1; raise notice 'FAIL membership count is not 1';
  end if;

  -- 3. ticket_message is untouched — the feature that already depends on it
  --    (support notifications) must keep working.
  if exists (select 1 from pg_publication_tables
              where pubname='supabase_realtime' and schemaname='public'
                and tablename='ticket_message')
  then pass := pass+1; raise notice 'PASS ticket_message is still published';
  else fail := fail+1; raise notice 'FAIL ticket_message lost its membership';
  end if;

  -- 4. Nothing else was published. communication_thread is NOT added: the
  --    client reads the thread on demand, so publishing it would broadcast
  --    every thread row to every session for nothing.
  if (select count(*) from pg_publication_tables where pubname='supabase_realtime') = 2
  then pass := pass+1; raise notice 'PASS publication holds exactly 2 tables';
  else fail := fail+1; raise notice 'FAIL publication holds % tables',
       (select count(*) from pg_publication_tables where pubname='supabase_realtime');
  end if;

  if not exists (select 1 from pg_publication_tables
                  where pubname='supabase_realtime' and tablename='communication_thread')
  then pass := pass+1; raise notice 'PASS communication_thread was NOT published';
  else fail := fail+1; raise notice 'FAIL communication_thread was published';
  end if;

  -- 5. REPLICA IDENTITY untouched (default 'd'). INSERT payloads carry the full
  --    new row at the default; only UPDATE/DELETE old_record would need more.
  if (select relreplident from pg_class where oid='public.communication_message'::regclass) = 'd'
  then pass := pass+1; raise notice 'PASS replica identity is still DEFAULT';
  else fail := fail+1; raise notice 'FAIL replica identity was changed';
  end if;

  -- 6. RLS IS DELIBERATELY UNTOUCHED on both tables: still enabled, still one
  --    permissive policy each whose USING is literally `true`. A separate
  --    security review owns these; this migration must not pre-empt it, and it
  --    must not quietly widen them either.
  if (select relrowsecurity from pg_class where oid='public.communication_message'::regclass)
     and (select relrowsecurity from pg_class where oid='public.communication_thread'::regclass)
  then pass := pass+1; raise notice 'PASS row security still enabled on both tables';
  else fail := fail+1; raise notice 'FAIL row security changed';
  end if;

  select bool_and(p.qual = 'true' and p.policyname = 'authenticated_all')
    into procedure_check
    from pg_policies p
   where p.schemaname='public'
     and p.tablename in ('communication_message','communication_thread');
  if coalesce(procedure_check,false)
     and (select count(*) from pg_policies
           where schemaname='public'
             and tablename in ('communication_message','communication_thread')) = 2
  then pass := pass+1; raise notice 'PASS both policies unchanged (authenticated_all / true), none added';
  else fail := fail+1; raise notice 'FAIL policy set changed';
  end if;

  -- 7. No table, column, index, trigger or function was added by the migration.
  if not exists (
        select 1 from information_schema.columns
         where table_schema='public' and table_name='communication_message'
           and column_name not in ('id','thread_id','channel','direction',
                                   'from_email','from_name','subject','created_at'))
  then pass := pass+1; raise notice 'PASS no column added to communication_message';
  else fail := fail+1; raise notice 'FAIL a column was added';
  end if;

  if not exists (select 1 from pg_trigger t
                  join pg_class c on c.oid=t.tgrelid
                 where c.relname in ('communication_message','communication_thread')
                   and not t.tgisinternal)
  then pass := pass+1; raise notice 'PASS no trigger added';
  else fail := fail+1; raise notice 'FAIL a trigger was added';
  end if;

  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public')
  then pass := pass+1; raise notice 'PASS no function created in public';
  else fail := fail+1; raise notice 'FAIL a function was created in public';
  end if;

  procedure_note := format('%s passed, %s failed', pass, fail);
  raise notice '----------------------------------------';
  if fail > 0 then
    raise exception 'communication_realtime proof FAILED: %', procedure_note;
  end if;
  raise notice 'communication_realtime proof passed: %', procedure_note;
end $$;
