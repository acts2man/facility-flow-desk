-- B2 PROOF, part 1. Runs after PR A and PR B are applied (inside this same rolled-back batch) and BEFORE B2.
-- It creates five probe rows in resident_document (as the table owner, inside the transaction), then records what each of the ten NON-overseer seats
-- can see and do with them. Part 2 (08b) applies B2, repeats the measurement, and runs the named overseer tests.
create temp table b2ids (k text primary key, v text);
create temp table b2g (phase text, seat text, cells text);
create temp table b2t (ord serial, name text, result text, detail text);

create or replace function pg_temp.rd_cell(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare n bigint := 0; c text;
begin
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

create or replace function pg_temp.rd_seen(p_uid uuid, p_keys text[]) returns text language plpgsql as $f$
declare n bigint; ids text[];
begin
  select array_agg(v) into ids from b2ids where k = any (p_keys);
  perform pg_temp.as_user(p_uid);
  select count(*) into n from public.resident_document d where d.id::text = any (ids);
  reset role;
  return n::text;
end $f$;

create or replace function pg_temp.rd_id(p_key text) returns text language sql as $$ select v from b2ids where k = p_key $$;

create or replace function pg_temp.rd_ins_sql(p_key text) returns text language sql as $$
  select format('insert into public.resident_document select * from jsonb_populate_record(null::public.resident_document, jsonb_set((select to_jsonb(d) from public.resident_document d where d.id::text = %L), ''{id}'', to_jsonb(%L::text)))', pg_temp.rd_id(p_key), gen_random_uuid()::text)
$$;
create or replace function pg_temp.rd_upd_sql(p_key text, p_set text) returns text language sql as $$
  select format('update public.resident_document set %s where id::text = %L', p_set, pg_temp.rd_id(p_key))
$$;
create or replace function pg_temp.rd_del_sql(p_key text) returns text language sql as $$
  select format('delete from public.resident_document where id::text = %L', pg_temp.rd_id(p_key))
$$;

create or replace function pg_temp.rd_measure(p_phase text) returns void language plpgsql as $f$
declare s record;
begin
  for s in select label, uid from lu where label not in ('A','B') order by label loop
    insert into b2g values (p_phase, s.label, format('seen=%s ins(vis1)=%s upd(vis1)=%s del(vis1)=%s upd(hid1)=%s del(hid1)=%s upd(pin1)=%s',
      pg_temp.rd_seen(s.uid, array['vis1','hid1','pin1','vis2','hid2']),
      pg_temp.rd_cell(s.uid, pg_temp.rd_ins_sql('vis1')),
      pg_temp.rd_cell(s.uid, pg_temp.rd_upd_sql('vis1', 'id = id')),
      pg_temp.rd_cell(s.uid, pg_temp.rd_del_sql('vis1')),
      pg_temp.rd_cell(s.uid, pg_temp.rd_upd_sql('hid1', 'id = id')),
      pg_temp.rd_cell(s.uid, pg_temp.rd_del_sql('hid1')),
      pg_temp.rd_cell(s.uid, pg_temp.rd_upd_sql('pin1', 'id = id'))));
  end loop;
  reset role;
end $f$;

do $mk$
declare r1 text; r2 text; f1 uuid; f2 uuid; base jsonb;
  mk text[][] := array[['hid1','rate_justification'],['vis1','lic_601'],['pin1','ach_cc_form'],['hid2','rate_justification'],['vis2','lic_601']];
  i int; nid uuid; j jsonb; res text;
begin
  select v::uuid into f1 from lt where k = 'f1'; select v::uuid into f2 from lt where k = 'f2';
  select a.resident_id::text into r1 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id join public.resident r on r.id = a.resident_id
    where rm.facility_id = f1 and a.status = 'active' and r.status = 'active' order by a.id limit 1;
  select a.resident_id::text into r2 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id join public.resident r on r.id = a.resident_id
    where rm.facility_id = f2 and a.status = 'active' and r.status = 'active' order by a.id limit 1;
  if r1 is null or r2 is null then raise exception 'B2 PROOF INVALID: no active resident in one of the two test homes (r1=%, r2=%)', r1, r2; end if;
  select to_jsonb(d) into base from public.resident_document d order by d.id limit 1;
  if base is null then raise exception 'B2 PROOF INVALID: resident_document has no row to clone'; end if;
  insert into b2ids values ('r1', r1), ('r2', r2);
  for i in 1..5 loop
    nid := gen_random_uuid(); res := case when mk[i][1] like '%2' then r2 else r1 end;
    j := jsonb_set(jsonb_set(jsonb_set(base, '{id}', to_jsonb(nid::text)), '{resident_id}', to_jsonb(res)), '{document_type}', to_jsonb(mk[i][2]));
    j := jsonb_set(j, '{file_url}', case when mk[i][2] = 'ach_cc_form' then 'null'::jsonb
         else to_jsonb('https://example.invalid/storage/v1/object/public/resident-documents/' || res || '/b2probe-' || mk[i][1] || '.pdf') end);
    insert into public.resident_document select * from jsonb_populate_record(null::public.resident_document, j);
    insert into b2ids values (mk[i][1], nid::text);
  end loop;
  perform pg_temp.rd_measure('before');
end $mk$;
