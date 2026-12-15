-- B3 PROOF, part 1. Runs after PR A, PR B and B2 are applied (inside this same rolled-back batch) and BEFORE B3.
-- It makes a few probe rows as the table owner (inside the transaction), then records, for each of the ten NON-overseer seats and each table B3 touches,
-- what the seat can read and what its add / change / delete attempts do. It also records what overseer A reaches before B3. Part 2 (09b) applies B3,
-- repeats the measurement, compares it, and runs the named overseer tests. Always ends in RAISE EXCEPTION (rolled back) in part 2.
-- Cell codes: S = worked (>= 1 row), 0 = ran, 0 rows, n/a = could not be built, otherwise the SQLSTATE (42501 = refused by row security).
create temp table b3ids (k text primary key, v text);
create temp table b3g (phase text, seat text, tbl text, cells text);
create temp table b3a (phase text, tbl text, n text);
create temp table b3t (ord serial, name text, result text, detail text);
create temp table b3tabs (ord serial, tbl text primary key);
insert into b3tabs (tbl) values ('care_home'), ('facility'), ('facility_document'), ('facility_license'), ('facility_licensing_visit'),
  ('user_facility_access'), ('functional_assignment'), ('assignment'), ('resident_contact'), ('resident_transportation'),
  ('resident_transportation_profile'), ('lic602_record'), ('lic603_record'), ('lic625_record'), ('resident_stay'), ('move_history');

create or replace function pg_temp.b3_cell(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare n bigint := 0; c text;
begin
  if p_sql is null then return 'n/a'; end if;
  perform pg_temp.as_user(p_uid);
  begin
    execute p_sql; get diagnostics n = row_count;
    raise exception 'undo' using errcode = 'P0099';
  exception when others then
    if sqlstate = 'P0099' then c := case when n > 0 then 'S' else '0' end; else c := sqlstate; end if;
  end;
  reset role;
  return c;
end $f$;

create or replace function pg_temp.b3_count(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare n bigint; c text;
begin
  perform pg_temp.as_user(p_uid);
  begin execute p_sql into n; c := n::text; exception when others then c := sqlstate; end;
  reset role;
  return c;
end $f$;

-- generic statements for a table (column picked from the catalogue so no table needs an "id")
create or replace function pg_temp.b3_upd_sql(t text) returns text language plpgsql as $f$
declare col text;
begin
  select column_name into col from information_schema.columns where table_schema = 'public' and table_name = t order by ordinal_position limit 1;
  return format('update public.%I set %I = %I where ctid in (select ctid from public.%I limit 3)', t, col, col, t);
end $f$;
create or replace function pg_temp.b3_del_sql(t text) returns text language sql as $$
  select format('delete from public.%I where ctid in (select ctid from public.%I limit 1)', t, t)
$$;
create or replace function pg_temp.b3_ins_sql(t text) returns text language plpgsql as $f$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'id' and data_type = 'uuid') then return null; end if;
  return format('insert into public.%I select (jsonb_populate_record(null::public.%I, jsonb_set(to_jsonb(x), ''{id}'', to_jsonb(%L::text)))).* from (select * from public.%I limit 1) x', t, t, gen_random_uuid()::text, t);
end $f$;

create or replace function pg_temp.b3_measure(p_phase text) returns void language plpgsql as $f$
declare s record; tb record; f1 uuid; f2 uuid; cs text;
begin
  select v::uuid into f1 from lt where k = 'f1'; select v::uuid into f2 from lt where k = 'f2';
  for s in select label, uid from lu where label not in ('A','B') order by label loop
    for tb in select tbl from b3tabs order by ord loop
      insert into b3g values (p_phase, s.label, tb.tbl, format('seen=%s upd=%s ins=%s del=%s',
        pg_temp.b3_count(s.uid, format('select count(*) from public.%I', tb.tbl)),
        pg_temp.b3_cell(s.uid, pg_temp.b3_upd_sql(tb.tbl)),
        pg_temp.b3_cell(s.uid, pg_temp.b3_ins_sql(tb.tbl)),
        pg_temp.b3_cell(s.uid, pg_temp.b3_del_sql(tb.tbl))));
    end loop;
    insert into b3g values (p_phase, s.label, 'storage:facility-documents', format('seen_f1=%s seen_f2=%s seen_all=%s',
      pg_temp.b3_count(s.uid, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f1::text || '/%')),
      pg_temp.b3_count(s.uid, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f2::text || '/%')),
      pg_temp.b3_count(s.uid, 'select count(*) from storage.objects where bucket_id = ''facility-documents''')));
  end loop;
  reset role;
end $f$;

-- what overseer A reaches, as counts and cells (used before and after)
create or replace function pg_temp.b3_a_measure(p_phase text) returns void language plpgsql as $f$
declare uA uuid; f1 uuid; f2 uuid; tb record; allowA text[]; n text; vv text;
begin
  select uid into uA from lu where label = 'A';
  select v::uuid into f1 from lt where k = 'f1'; select v::uuid into f2 from lt where k = 'f2';
  select coalesce(array_agg(distinct r.id::text), '{}') into allowA from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed bb on bb.id = a.bed_id join public.room rm on rm.id = bb.room_id where rm.facility_id = f1 and r.status = 'active';
  for tb in select tbl from b3tabs order by ord loop
    insert into b3a values (p_phase, 'seen:' || tb.tbl, pg_temp.b3_count(uA, format('select count(*) from public.%I', tb.tbl)));
  end loop;
  insert into b3a values (p_phase, 'seen:storage f1 folder', pg_temp.b3_count(uA, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f1::text || '/%')));
  insert into b3a values (p_phase, 'seen:storage f2 folder', pg_temp.b3_count(uA, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f2::text || '/%')));
  -- with the Residents tab: rows of other homes' residents in the eight resident-keyed tables
  update public.user_profile set tab_access = '["Residents"]'::jsonb where id = uA;
  foreach vv in array array['resident_contact','resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record','resident_stay','move_history'] loop
    insert into b3a values (p_phase, 'outside_rows_with_Residents_tab:' || vv,
      pg_temp.b3_count(uA, format('select count(*) filter (where not (resident_id::text = any (%L::text[]))) from public.%I', allowA::text, vv)));
  end loop;
  update public.user_profile set tab_access = '[]'::jsonb where id = uA;
  reset role;
end $f$;

do $mk$
declare f1 uuid; f2 uuid; ch1 text; ch2 text; i int; t text; base jsonb; j jsonb; nid uuid; kx text; fid uuid; made text := '';
begin
  select v::uuid into f1 from lt where k = 'f1'; select v::uuid into f2 from lt where k = 'f2';
  select id::text into ch1 from public.care_home where facility_id = f1 order by id limit 1;
  select id::text into ch2 from public.care_home where facility_id = f2 order by id limit 1;
  if ch1 is null or ch2 is null then raise exception 'B3 PROOF INVALID: care_home has no row for one of the two test homes (ch1=%, ch2=%)', ch1, ch2; end if;
  insert into b3ids values ('ch1', ch1), ('ch2', ch2);
  -- staff-role probe rows: one for each home's care home (never a real person)
  insert into public.functional_assignment (user_email, assigned_role, care_home_id) values
    ('b3probe-home1@example.invalid', 'caregiver', ch1), ('b3probe-home2@example.invalid', 'caregiver', ch2);
  -- probe rows for the three facility tables (clone an existing row when there is one, else try a bare row); a table that cannot be filled is reported, not hidden
  foreach t in array array['facility_document', 'facility_license', 'facility_licensing_visit'] loop
    foreach kx in array array['1', '2'] loop
      fid := case when kx = '1' then f1 else f2 end;
      begin
        execute format('select to_jsonb(x) from (select * from public.%I order by 1 limit 1) x', t) into base;
        if base is null then
          execute format('insert into public.%I (facility_id) values (%L) returning id', t, fid) into nid;
        else
          nid := gen_random_uuid();
          j := jsonb_set(jsonb_set(base, '{id}', to_jsonb(nid::text)), '{facility_id}', to_jsonb(fid::text));
          execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, %L::jsonb)', t, t, j::text);
        end if;
        insert into b3ids values (t || kx, nid::text);
        made := made || t || kx || ' ';
      exception when others then
        insert into b3ids values (t || kx, 'NONE:' || sqlstate);
      end;
    end loop;
  end loop;
  -- two stub files in the facility-documents bucket, one per home folder (rolled back with everything else)
  insert into storage.objects (bucket_id, name) values ('facility-documents', f1::text || '/b3probe-own.pdf'), ('facility-documents', f2::text || '/b3probe-other.pdf');
  insert into b3ids values ('f1', f1::text), ('f2', f2::text);
end $mk$;

select pg_temp.b3_measure('before');
select pg_temp.b3_a_measure('before');
