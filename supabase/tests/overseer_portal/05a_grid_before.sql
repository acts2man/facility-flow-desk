-- PR B WRITE GRID, part 1 (runs after core + migration 2 + 02a seats, BEFORE migration 3).
-- For each of the ten non-overseer seats, on each of the 16 tables, tries INSERT, UPDATE (set id = id) and DELETE of one existing row.
-- Every attempt runs inside its own sub-transaction that is always undone, so nothing it does survives and each cell is measured on the
-- same data. One letter per cell:  S = it worked (>=1 row)   0 = ran, 0 rows (hidden by row security)   X = refused 42501
--   u = unique violation 23505   n = not-null violation 23502   f = foreign key 23503   c = check 23514   ? = any other error
--   - = the table has no row to test with.
-- The same function runs again after migration 3 (05b). A seat that is not an overseer must show the SAME letter in both runs, every cell.
create temp table gr (phase text, seat text, cmd text, codes text, odd text);
create temp table gridreport (v text);
create temp table gtables (ord int primary key, tbl text);
insert into gtables values (1,'resident'),(2,'resident_note'),(3,'assignment'),(4,'medication'),(5,'medication_log'),(6,'resident_document'),
  (7,'resident_alert'),(8,'resident_health_flag'),(9,'resident_hold_event'),(10,'resident_billing_flag'),(11,'insurance_policy'),(12,'bed'),
  (13,'room'),(14,'accounting_invoice'),(15,'billing_profile_operational'),(16,'care_home_file');

create or replace function pg_temp.grid_run(p_phase text) returns void language plpgsql as $f$
declare
  s record; t record; cmd text; stmt text; rowj jsonb; insj jsonb; idv text; cols text; n bigint := 0; c text; st text;
  codes text; odd text; hasrow boolean;
  map jsonb := '{"42501":"X","23505":"u","23502":"n","23503":"f","23514":"c"}';
begin
  for s in select label, uid from lu where label not in ('A','B') order by label loop
    foreach cmd in array array['insert','update','delete'] loop
      codes := ''; odd := '';
      for t in select ord, tbl from gtables order by ord loop
        reset role;
        execute format('select to_jsonb(x) from public.%I x limit 1', t.tbl) into rowj;
        hasrow := rowj is not null;
        if not hasrow then codes := codes || '-'; continue; end if;
        idv := rowj->>'id';
        select string_agg(quote_ident(a.attname), ',' order by a.attnum) into cols
          from pg_attribute a join pg_class k on k.oid = a.attrelid join pg_namespace ns on ns.oid = k.relnamespace
         where ns.nspname = 'public' and k.relname = t.tbl and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity <> 'a';
        insj := case when idv ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then jsonb_set(rowj, '{id}', to_jsonb(gen_random_uuid()::text)) else rowj - 'id' end;
        perform set_config('grid.id', coalesce(idv, ''), true);
        perform set_config('grid.ins', insj::text, true);
        -- use the primary-key index when the id is a uuid (a cast on the column forces a full scan with row security checked on every row: that is what made the first run take over a minute)
        stmt := case cmd
          when 'insert' then format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, current_setting(''grid.ins'')::jsonb)', t.tbl, cols, cols, t.tbl)
          when 'update' then format('update public.%I set id = id where %s', t.tbl, case when idv ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then 'id = current_setting(''grid.id'')::uuid' else 'id::text = current_setting(''grid.id'')' end)
          else format('delete from public.%I where %s', t.tbl, case when idv ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then 'id = current_setting(''grid.id'')::uuid' else 'id::text = current_setting(''grid.id'')' end) end;
        perform pg_temp.as_user(s.uid);
        n := 0;
        begin
          execute stmt; get diagnostics n = row_count;
          raise exception 'undo' using errcode = 'P0099';
        exception when others then
          if sqlstate = 'P0099' then c := case when n > 0 then 'S' else '0' end;
          else c := coalesce(map->>sqlstate, '?'); if c = '?' then odd := odd || t.tbl || '=' || sqlstate || ' '; end if; end if;
        end;
        codes := codes || c;
      end loop;
      reset role;
      insert into gr values (p_phase, s.label, cmd, codes, odd);
    end loop;
  end loop;
  reset role;
end $f$;

do $g$ begin perform pg_temp.grid_run('before'); end $g$;
