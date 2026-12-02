-- Storage lock proof, part 2 (runs AFTER migration 4). Always ends in RAISE.
do $t$
declare res text[] := '{}'; lbl text; u uuid; tb text; n bigint; v_before text; bad int := 0; ok int := 0; f1 uuid; f2 uuid; r1 uuid; r2 uuid;
        hidden_names text[]; vis_n bigint; hid_n bigint; foreign_n bigint; own_total bigint; nm text;
begin
  select v::uuid into f1 from lt where k = 'f1'; select v::uuid into f2 from lt where k = 'f2';
  select v into r1 from tmeta where k = 'r1'; select v into r2 from tmeta where k = 'r2';
  -- every other seat reads exactly what it read before
  foreach lbl in array array['exec','comp','acct','caregiver','it'] loop
    select uid into u from lu where label = lbl;
    foreach tb in array array['resident-documents','resident-photos','discharge-paperwork','care-home-files','facility-documents'] loop
      select v into v_before from st where k = 'before.' || lbl || '.' || tb;
      perform pg_temp.as_user(u); select count(*) into n from storage.objects where bucket_id = tb; reset role;
      if v_before = n::text then ok := ok + 1; else bad := bad + 1; res := res || ('MISMATCH ' || lbl || ' ' || tb || ' before=' || v_before || ' after=' || n); end if;
    end loop;
  end loop;
  res := res || ('STORAGE: non-overseer seats x buckets compared: ' || (ok + bad) || ', identical: ' || ok || ', different: ' || bad);
  -- the overseers
  foreach lbl in array array['A','B'] loop
    select uid into u from lu where label = lbl;
    foreach tb in array array['resident-documents','resident-photos','discharge-paperwork','care-home-files','facility-documents'] loop
      select v into v_before from st where k = 'before.' || lbl || '.' || tb;
      perform pg_temp.as_user(u); select count(*) into n from storage.objects where bucket_id = tb; reset role;
      res := res || ('OVERSEER ' || lbl || ' can list in ' || tb || ': before=' || v_before || ' after=' || n);
    end loop;
  end loop;
  -- objects recorded with a HIDDEN document type, and objects with no record at all, in resident-documents
  select coalesce(array_agg(o.name), '{}') into hidden_names from storage.objects o
    where o.bucket_id = 'resident-documents' and exists (select 1 from public.resident_document d where d.resident_id::text = split_part(o.name, '/', 1)
      and not (d.document_type = any (public.overseer_visible_doc_types())) and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = o.name);
  res := res || ('files in resident-documents recorded with a HIDDEN type: ' || cardinality(hidden_names));
  select count(*) into own_total from storage.objects o where o.bucket_id = 'resident-documents' and split_part(o.name, '/', 1) in
    (select a.resident_id::text from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id where a.status = 'active' and rm.facility_id = f1);
  perform pg_temp.as_user((select uid from lu where label = 'A'));
  select count(*) into vis_n from storage.objects where bucket_id = 'resident-documents';
  select count(*) into hid_n from storage.objects where bucket_id = 'resident-documents' and name = any (hidden_names);
  select count(*) into foreign_n from storage.objects o where o.bucket_id = 'resident-documents' and split_part(o.name, '/', 1) not in
    (select a.resident_id::text from public.assignment a where a.status = 'active');
  reset role;
  res := res || ('A: files in her homes'' residents folders (all types)=' || own_total || '; A can read=' || vis_n || '; of which HIDDEN-type=' || hid_n || ' (expect 0); of which not a resident of hers=' || foreign_n || ' (expect 0)');
  -- B must not see A's files
  perform pg_temp.as_user((select uid from lu where label = 'B'));
  select count(*) into n from storage.objects o where o.bucket_id = 'resident-documents' and split_part(o.name, '/', 1) = r1::text;
  reset role;
  res := res || ('B can read files of A''s resident (expect 0): ' || n);
  -- uploads, replaces, deletes
  perform pg_temp.as_user((select uid from lu where label = 'A'));
  begin insert into storage.objects (bucket_id, name) values ('resident-documents', r1::text || '/test-' || gen_random_uuid() || '.pdf'); res := res || 'PASS A uploads a document for a resident in her home'::text;
  exception when others then res := res || ('FAIL A upload for her resident refused ' || sqlstate || ' ' || sqlerrm); end;
  begin insert into storage.objects (bucket_id, name) values ('resident-documents', r2::text || '/test-' || gen_random_uuid() || '.pdf'); res := res || 'FAIL A uploaded for a resident in ANOTHER home'::text;
  exception when others then res := res || ('PASS A upload for another home refused ' || sqlstate); end;
  -- Owner decision 2026-12-02: an overseer may add files ONLY to the private resident-documents folder of her own residents
  -- (and to walkthrough-photos, which has its own policy). Every other bucket, including the public discharge-paperwork, is refused.
  begin insert into storage.objects (bucket_id, name) values ('discharge-paperwork', 'misc/test-' || gen_random_uuid() || '.pdf'); res := res || 'FAIL A uploaded into the PUBLIC discharge-paperwork bucket'::text;
  exception when others then res := res || ('PASS A upload into discharge-paperwork refused ' || sqlstate); end;
  begin insert into storage.objects (bucket_id, name) values ('resident-photos', r1::text || '/test-' || gen_random_uuid() || '.jpg'); res := res || 'FAIL A uploaded into resident-photos'::text;
  exception when others then res := res || ('PASS A upload into resident-photos refused ' || sqlstate); end;
  begin insert into storage.objects (bucket_id, name) values ('care-home-files', 'misc/test-' || gen_random_uuid() || '.pdf'); res := res || 'FAIL A uploaded into care-home-files'::text;
  exception when others then res := res || ('PASS A upload into care-home-files refused ' || sqlstate); end;
  begin insert into storage.objects (bucket_id, name) values ('facility-documents', 'misc/test-' || gen_random_uuid() || '.pdf'); res := res || 'FAIL A uploaded into facility-documents'::text;
  exception when others then res := res || ('PASS A upload into facility-documents refused ' || sqlstate); end;
  declare wpr uuid; begin
    wpr := (public.walkthrough_start(null, current_date, gen_random_uuid())->'walkthrough'->>'id')::uuid;
    begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wpr || '/' || gen_random_uuid() || '.jpg'); res := res || 'PASS A still uploads into her own walkthrough draft after migration 4'::text;
    exception when others then res := res || ('FAIL A walkthrough upload refused after migration 4 ' || sqlstate); end;
    reset role;
    perform pg_temp.as_user((select uid from lu where label = 'B'));
    begin insert into storage.objects (bucket_id, name) values ('walkthrough-photos', wpr || '/' || gen_random_uuid() || '.jpg'); res := res || 'FAIL B uploaded into A walkthrough after migration 4'::text;
    exception when others then res := res || ('PASS B walkthrough upload into A draft refused ' || sqlstate); end;
    reset role;
    perform pg_temp.as_user((select uid from lu where label = 'exec'));
    begin insert into storage.objects (bucket_id, name) values ('discharge-paperwork', 'misc/test-' || gen_random_uuid() || '.pdf'); res := res || 'PASS executive_director still uploads into discharge-paperwork (unchanged)'::text;
    exception when others then res := res || ('FAIL executive_director discharge upload refused ' || sqlstate); end;
    reset role;
    perform pg_temp.as_user((select uid from lu where label = 'A'));
  end;
  reset role;
  perform pg_temp.as_user((select uid from lu where label = 'exec'));
  begin insert into storage.objects (bucket_id, name) values ('care-home-files', 'misc/test-' || gen_random_uuid() || '.pdf'); res := res || 'PASS executive_director still uploads into care-home-files (unchanged; this is what the To-Do and Checklist tabs do)'::text;
  exception when others then res := res || ('FAIL executive_director care-home-files upload refused ' || sqlstate); end;
  reset role;
  perform pg_temp.as_user((select uid from lu where label = 'A'));
  select count(*) into n from storage.objects where bucket_id = 'care-home-files'; res := res || ('A can list care-home-files (expect 0): ' || n);
  select count(*) into n from storage.objects where bucket_id = 'discharge-paperwork'; res := res || ('A can read discharge-paperwork files (expect 0): ' || n);
  begin delete from storage.objects where bucket_id = 'resident-documents' and name = (select name from storage.objects where bucket_id = 'resident-documents' limit 1); get diagnostics n = row_count; res := res || ('A deletes a resident file: rows=' || n || ' (0 expected)'); exception when others then res := res || ('PASS A delete refused ' || sqlstate); end;
  begin update storage.objects set name = name where bucket_id = 'resident-documents' and name = (select name from storage.objects where bucket_id = 'resident-documents' limit 1); get diagnostics n = row_count; res := res || ('A replaces a resident file: rows=' || n || ' (0 expected)'); exception when others then res := res || ('PASS A replace refused ' || sqlstate); end;
  reset role;
  -- PASS lines are shortened so the whole report fits in one tool answer; every other line (FAIL, MISMATCH, counts) is shown in full.
  raise exception E'PART 1 - WALKTHROUGH, STORAGE, MIGRATION 2, MAR AUDIT (rolled back; PASS lines shortened)\n%\n\nPART 2 - DATABASE LOCKS (rolled back)\n%\n\nPART 3 - FILE STORAGE LOCKS (rolled back; PASS lines shortened)\n%',
    (select string_agg(case when l like 'PASS%' then left(l, 58) else left(l, 230) end, E'\n' order by i) from unnest(string_to_array((select v from tt where k = 'res1'), E'\n')) with ordinality as x(l, i)),
    (select v from tt where k = 'res2'),
    (select string_agg(case when l like 'PASS%' then left(l, 58) else left(l, 230) end, E'\n' order by i) from unnest(res) with ordinality as x(l, i));
end $t$;
