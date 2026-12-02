do $test$
declare
  res text[] := '{}';
  u_a uuid; u_b uuid; u_out uuid; u_comp uuid; u_lead uuid; r1 uuid; r2 uuid; ncontact uuid;
  n int; v1 text; v2 text; lbl2 text; c1 bigint; c2 bigint; c3 bigint; lbl text; u uuid; cnt bigint;
begin
  select uid into u_a from tu where label='A'; select uid into u_b from tu where label='B'; select uid into u_out from tu where label='out';
  select uid into u_comp from tu where label='comp'; select uid into u_lead from tu where label='lead';
  select v into r1 from tmeta where k='r1'; select v into r2 from tmeta where k='r2';
  for lbl in select 'TEST USER ' || t.label || ': functional role=' || coalesce((select string_agg(fa.assigned_role, ',') from public.functional_assignment fa where lower(fa.user_email)=lower(t.email)), 'none') || '; platform role=' || coalesce((select role from public.user_profile where id=t.uid), '?') || '; tab grants=' || coalesce((select jsonb_array_length(tab_access) from public.user_profile where id=t.uid), 0) from tu t order by t.label loop res := res || lbl; end loop;
  foreach lbl in array array['lead','comp','out','A','B'] loop
    select uid into u from tu where label = lbl;
    v1 := (select v from tt where k='before.'||lbl||'.contacts'); v2 := (select v from tt where k='before.'||lbl||'.transport'); lbl2 := (select v from tt where k='before.'||lbl||'.lic602');
    perform pg_temp.as_user(u);
    c1 := (select count(*) from public.resident_contact); c2 := (select count(*) from public.resident_transportation); c3 := (select count(*) from public.lic602_record);
    reset role;
    res := res || ('READABLE after migration 2, seat ' || lbl || ': contacts before=' || v1 || ' after=' || c1 || ' | transport before=' || v2 || ' after=' || c2 || ' | lic602 before=' || lbl2 || ' after=' || c3);
  end loop;
  -- A adds and edits for a resident in her own home; cannot delete
  perform pg_temp.as_user(u_a);
  begin insert into public.resident_contact (resident_id) values (r1) returning id into ncontact; res := res || 'PASS A adds a contact for a resident in her home'::text;
  exception when others then res := res || ('FAIL A add contact ' || sqlstate || ' ' || sqlerrm); end;
  begin update public.resident_contact set resident_id = r1 where id = ncontact; get diagnostics n = row_count; res := res || ('A edits that contact: rows=' || n);
  exception when others then res := res || ('FAIL A edit contact ' || sqlstate); end;
  begin delete from public.resident_contact where id = ncontact; get diagnostics n = row_count; res := res || ('A deletes that contact: rows deleted=' || n || ' (0 expected: no delete policy)');
  exception when others then res := res || ('PASS A delete refused ' || sqlstate); end;
  begin insert into public.lic602_record (resident_id, expiration_date) values (r1::text, current_date + 365); res := res || 'PASS A adds a LIC 602 record for her resident'::text;
  exception when others then res := res || ('FAIL A add lic602 ' || sqlstate || ' ' || sqlerrm); end;
  begin insert into public.resident_transportation (resident_id) values (r1); res := res || 'PASS A adds a transportation row for her resident'::text;
  exception when others then res := res || ('FAIL A add transport ' || sqlstate || ' ' || sqlerrm); end;
  begin insert into public.resident_contact (resident_id) values (r2); res := res || 'FAIL A added a contact for a resident in ANOTHER home'::text;
  exception when others then res := res || ('PASS A add contact for another home refused ' || sqlstate); end;
  reset role;
  select count(*) into cnt from public.resident_contact where id = ncontact;
  res := res || ('contact still exists after the overseer delete attempt (expect 1): ' || cnt);
  -- second overseer B cannot see or touch A's resident
  perform pg_temp.as_user(u_b);
  res := res || ('B reads contacts of A''s resident (expect 0): ' || (select count(*) from public.resident_contact where resident_id = r1));
  res := res || ('B reads lic602 of A''s resident (expect 0): ' || (select count(*) from public.lic602_record where resident_id = r1::text));
  res := res || ('B reads transportation of A''s resident (expect 0): ' || (select count(*) from public.resident_transportation where resident_id = r1));
  begin insert into public.resident_contact (resident_id) values (r1); res := res || 'FAIL B added a contact in A home'::text;
  exception when others then res := res || ('PASS B add contact in A home refused ' || sqlstate); end;
  begin update public.lic602_record set expiration_date = current_date where resident_id = r1::text; get diagnostics n = row_count; res := res || ('B updates A''s lic602: rows=' || n || ' (0 expected)');
  exception when others then res := res || ('PASS B update refused ' || sqlstate); end;
  reset role;
  -- the caregiver and leadership seats see exactly what they saw before (compared in the READABLE lines above)
  perform pg_temp.as_user(u_out);
  begin insert into public.resident_contact (resident_id) values (r1); res := res || 'FAIL caregiver added a contact (was refused before)'::text;
  exception when others then res := res || ('PASS caregiver add contact still refused ' || sqlstate); end;
  reset role;
  raise exception E'PART 1A - MIGRATION 2 RESIDENT ACCESS (rolled back)\n%', array_to_string(res, E'\n');
end $test$;
