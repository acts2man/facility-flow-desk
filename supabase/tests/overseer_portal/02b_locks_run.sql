-- Locks proof, part 2 (runs AFTER migration 3): after-counts, comparison for ten non-overseer seats, and the two overseers.
do $t$
declare res text[] := '{}'; r record; tbl text; n bigint; v_before text; f1 uuid; f2 uuid; bad int := 0; ok int := 0;
        t0 timestamptz; ms_a int; r_other uuid; u uuid; lbl text; cnt bigint; resA int; resB int;
begin
  select a.resident_id into r_other from public.assignment a join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id where a.status='active' and rm.facility_id = (select v::uuid from lt where k='f2') limit 1;
  select v::uuid into f1 from lt where k='f1'; select v::uuid into f2 from lt where k='f2';
  for r in select * from lu order by label loop
    res := res || ('SEAT ' || r.label || ': functional role=' || r.role || '; platform role=' || coalesce((select role from public.user_profile where id=r.uid), '?'));
  end loop;
  -- ten seats that are NOT overseers must read exactly what they read before
  for r in select * from lu where label not in ('A','B') order by label loop
    foreach tbl in array array['resident','resident_note','assignment','medication','medication_log','resident_document','resident_alert','resident_health_flag','resident_hold_event','resident_billing_flag','insurance_policy','bed','room','accounting_invoice','billing_profile_operational','care_home_file'] loop
      select v into v_before from lt where k = 'before.' || r.label || '.' || tbl;
      perform pg_temp.as_user(r.uid);
      execute format('select count(*) from public.%I', tbl) into n;
      reset role;
      if v_before = n::text then ok := ok + 1; else bad := bad + 1; res := res || ('MISMATCH seat ' || r.label || ' table ' || tbl || ' before=' || v_before || ' after=' || n); end if;
    end loop;
  end loop;
  res := res || ('NON-OVERSEER seats x tables compared: ' || (ok + bad) || ', identical: ' || ok || ', different: ' || bad);
  -- the overseers: before and after, and the leak test
  for r in select * from lu where label in ('A','B') order by label loop
    foreach tbl in array array['resident','resident_note','assignment','medication','medication_log','resident_document','resident_alert','resident_health_flag','resident_hold_event','resident_billing_flag','insurance_policy','bed','room','accounting_invoice','billing_profile_operational','care_home_file'] loop
      select v into v_before from lt where k = 'before.' || r.label || '.' || tbl;
      perform pg_temp.as_user(r.uid);
      execute format('select count(*) from public.%I', tbl) into n;
      reset role;
      res := res || ('OVERSEER ' || r.label || ' ' || tbl || ': before=' || v_before || ' after=' || n);
    end loop;
  end loop;
  -- every resident row an overseer can still read has an active assignment in one of her homes; and the two never overlap
  perform pg_temp.as_user((select uid from lu where label='A'));
  select count(*) into resA from public.resident;
  select count(*) into cnt from public.resident rr where not exists (select 1 from public.assignment a join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id where a.resident_id=rr.id and a.status='active' and rm.facility_id = f1);
  res := res || ('A readable residents=' || resA || '; of those NOT assigned to her home (expect 0)=' || cnt);
  reset role;
  perform pg_temp.as_user((select uid from lu where label='B'));
  select count(*) into resB from public.resident;
  select count(*) into cnt from public.resident rr where not exists (select 1 from public.assignment a join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id where a.resident_id=rr.id and a.status='active' and rm.facility_id = f2);
  res := res || ('B readable residents=' || resB || '; of those NOT assigned to her home (expect 0)=' || cnt);
  reset role;
  res := res || ('residents in home 1 / home 2 per the database: ' || (select count(distinct a.resident_id) from public.assignment a join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id join public.resident rr on rr.id=a.resident_id where a.status='active' and rr.status='active' and rm.facility_id=f1) || ' / ' || (select count(distinct a.resident_id) from public.assignment a join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id join public.resident rr on rr.id=a.resident_id where a.status='active' and rr.status='active' and rm.facility_id=f2));
  -- an overseer cannot write into another home
  perform pg_temp.as_user((select uid from lu where label='A'));
  begin insert into public.resident_note (resident_id, note_type) values (r_other, 'care');
    res := res || 'FAIL A wrote a note into another home'::text;
  exception when others then res := res || ('PASS A note for another home refused ' || sqlstate); end;
  begin update public.resident set updated_at = now() where id = r_other; get diagnostics n = row_count; res := res || ('A updates a resident of another home: rows=' || n || ' (0 expected)');
  exception when others then res := res || ('PASS A update of another home refused ' || sqlstate); end;
  reset role;
  -- timing: an exec reads the resident table 100 times
  -- care_home_file: staff-document rows are hidden from, and not writable by, an overseer; every other row type is unchanged
  perform pg_temp.as_user((select uid from lu where label='A'));
  select count(*) into n from public.care_home_file where primary_entity_type = 'staff';
  select count(*) into cnt from public.care_home_file where primary_entity_type is distinct from 'staff';
  res := res || ('A reads care_home_file: staff rows=' || n || ' (expect 0); other rows=' || cnt);
  begin insert into public.care_home_file (primary_entity_type, primary_entity_name) values ('staff', 'test'); res := res || 'FAIL A inserted a staff document row'::text;
  exception when others then res := res || ((case when sqlstate = '42501' then 'PASS' else 'CHECK (refused for another reason)' end) || ' A insert of a staff document row refused ' || sqlstate || ' ' || left(sqlerrm, 80)); end;
  reset role;
  perform pg_temp.as_user((select uid from lu where label='exec'));
  select count(*) into n from public.care_home_file where primary_entity_type = 'staff';
  res := res || ('executive_director reads care_home_file staff rows (unchanged, see before/after above): ' || n);
  reset role;
  res := res || ('care_home_file rows by type in the database (staff / other): ' || (select count(*) from public.care_home_file where primary_entity_type = 'staff') || ' / ' || (select count(*) from public.care_home_file where primary_entity_type is distinct from 'staff'));
  perform pg_temp.as_user((select uid from lu where label='exec'));
  t0 := clock_timestamp(); for r in select generate_series(1,100) loop perform count(*) from public.resident; end loop;
  ms_a := (extract(epoch from clock_timestamp() - t0) * 1000)::int; reset role;
  res := res || ('100 resident-table reads by an executive_director, after migration 3: ' || ms_a || ' ms');
  insert into tt values ('res2', array_to_string(res, E'\n'));
end $t$;
