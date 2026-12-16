-- NEW piece 7 (added after the reviewer finding on the care-home page; pieces 1-6 are the unmodified originals).
-- Question: if the screen check is bypassed, what can overseer A read and write for a home that is NOT hers (home f2)?
-- Tables the page itself uses and PR B does not lock: care_home, facility, functional_assignment (staff roles of a home), facility_document, and the
-- facility-documents storage bucket. Every write is inside a sub-block that is forced to roll back; the whole batch ends in RAISE EXCEPTION.
-- Tags: [PASS] closed to her, [FINDING] she reaches another home's data, [INFO] her own home for contrast, [CHECK] could not be tested.
do $probe$
declare
  res text[] := '{}'; uA uuid; f1 uuid; f2 uuid; n bigint; m bigint; c text; t text; cols text[]; ch2 text[]; ch1 text[]; ow bigint;
  tests text[][] := array[
    ['care_home', 'facility_id'], ['facility', 'id'], ['facility_document', 'facility_id'], ['facility_license', 'facility_id'],
    ['facility_licensing_visit', 'facility_id'], ['user_facility_access', 'facility_id'], ['room', 'facility_id']];
  i int; col text; reg regclass; q text; t0 timestamptz := clock_timestamp();
begin
  select lu.uid into uA from lu where lu.label = 'A';
  select lt.v::uuid into f1 from lt where lt.k = 'f1'; select lt.v::uuid into f2 from lt where lt.k = 'f2';
  if f2 is null then raise exception 'PIECE 7 INVALID: no second home'; end if;
  res := res || format('[INFO] her home f1=%s ; the other home f2=%s', left(f1::text, 8), left(f2::text, 8));
  for i in 1 .. array_length(tests, 1) loop
    t := tests[i][1]; col := tests[i][2]; reg := to_regclass('public.' || t);
    if reg is null then res := res || format('[CHECK] %s: table does not exist here', t); continue; end if;
    if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = col) then
      res := res || format('[CHECK] %s: no column %s', t, col); continue; end if;
    -- how many rows the table really holds for the other home (as the owner): a 0 on an empty table proves nothing
    execute format('select count(*) from public.%I where %I = $1', t, col) into ow using f2;
    -- READ, other home and her own home
    perform pg_temp.as_user(uA);
    begin
      execute format('select count(*) from public.%I where %I = $1', t, col) into n using f2;
      execute format('select count(*) from public.%I where %I = $1', t, col) into m using f1;
    exception when others then n := -1; m := -1; end;
    reset role;
    res := res || format('[%s] READ %s of the OTHER home: %s rows (her own home: %s; the table holds %s for that home)', case when n = 0 and ow = 0 then 'CHECK' when n = 0 then 'PASS' when n < 0 then 'CHECK' else 'FINDING' end, t, n, m, ow);
    -- WRITE one row of the other home, forced to roll back
    perform pg_temp.as_user(uA);
    begin
      begin
        execute format('update public.%I set %I = %I where %I = $1', t, col, col, col) using f2;
        get diagnostics n = row_count;
        raise exception 'undo' using errcode = 'P0099';
      exception when others then
        if sqlstate = 'P0099' then c := case when n > 0 then 'rows=' || n else '0 rows' end; else c := 'refused ' || sqlstate; end if;
      end;
    end;
    reset role;
    res := res || format('[%s] WRITE (update one row) %s of the OTHER home: %s%s', case when c like 'rows=%' then 'FINDING' when ow = 0 then 'CHECK' else 'PASS' end, t, c, case when ow = 0 then ' (no rows for that home to test with)' else '' end);
  end loop;
  -- staff roles of the other home: functional_assignment rows keyed by that home's care_home id
  if to_regclass('public.care_home') is not null and to_regclass('public.functional_assignment') is not null
     and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'functional_assignment' and column_name = 'care_home_id') then
    -- functional_assignment.care_home_id is TEXT on live (care_home.id is uuid), so compare as text
    select coalesce(array_agg(id::text), '{}') into ch2 from public.care_home where facility_id = f2;
    select coalesce(array_agg(id::text), '{}') into ch1 from public.care_home where facility_id = f1;
    select count(*) into m from public.functional_assignment where care_home_id = any (ch2);
    perform pg_temp.as_user(uA);
    begin select count(*) into n from public.functional_assignment where care_home_id = any (ch2); exception when others then n := -1; end;
    begin select count(*) into c from public.functional_assignment where care_home_id = any (ch1); exception when others then c := 'err ' || sqlstate; end;
    reset role;
    res := res || format('[%s] READ functional_assignment (staff and roles) of the OTHER home: %s rows (the table holds %s for that home; her own home: %s)', case when n = 0 and m = 0 then 'CHECK' when n = 0 then 'PASS' when n < 0 then 'CHECK' else 'FINDING' end, n, m, c);
  end if;
  -- files: the facility-documents bucket, folder = the other home's id
  perform pg_temp.as_user(uA);
  begin
    select count(*) into n from storage.objects where bucket_id = 'facility-documents' and name like f2::text || '/%';
    select count(*) into m from storage.objects where bucket_id = 'facility-documents' and name like f1::text || '/%';
  exception when others then n := -1; m := -1; end;
  reset role;
  select count(*) into ow from storage.objects where bucket_id = 'facility-documents' and name like f2::text || '/%';
  res := res || format('[%s] STORAGE facility-documents files in the OTHER home''s folder she can list: %s (her own home''s folder: %s; the bucket holds %s there)', case when n = 0 and ow = 0 then 'CHECK' when n = 0 then 'PASS' when n < 0 then 'CHECK' else 'FINDING' end, n, m, ow);
  -- the lists the Tasks page loads (all users, all staff roles, all facilities): what does the database return to A?
  perform pg_temp.as_user(uA);
  begin
    select count(*) into n from public.user_profile; select count(*) into m from public.user_profile where coalesce(is_active, false);
    res := res || format('[INFO] TASKS PAGE as A: user_profile rows she can read=%s (active %s)', n, m);
  exception when others then res := res || format('[INFO] TASKS PAGE as A: user_profile read refused %s', sqlstate); end;
  begin
    select count(*) into n from public.functional_assignment;
    res := res || format('[INFO] TASKS PAGE as A: functional_assignment rows she can read=%s (staff names and roles across all homes)', n);
  exception when others then res := res || format('[INFO] TASKS PAGE as A: functional_assignment read refused %s', sqlstate); end;
  begin
    select count(*) into n from public.facility; select count(*) into m from public.facility where id = f1;
    res := res || format('[INFO] TASKS PAGE as A: facility rows she can read=%s (her own: %s)', n, m);
  exception when others then res := res || format('[INFO] TASKS PAGE as A: facility read refused %s', sqlstate); end;
  begin
    select count(*) into n from public.task;
    res := res || format('[INFO] TASKS PAGE as A: task rows she can read=%s (a person-scoped rule should show only tasks she is a party to)', n);
  exception when others then res := res || format('[INFO] TASKS PAGE as A: task read refused %s', sqlstate); end;
  reset role;
  res := res || format('[INFO] probe ran %s ms', (extract(epoch from clock_timestamp() - t0) * 1000)::int);
  raise exception E'REVIEW PROBE RESULTS (piece 7)\n%', array_to_string(res, E'\n');
end $probe$;
