-- Behaviour proofs for 20261029132630_duplicate_person_check.sql.
-- Each block raises NOTICE '... passed' or fails the run.
\set ON_ERROR_STOP 1

-- T-george: the real case is strong against the active resident.
do $$
declare r record; n int;
begin
  select count(*) into n from find_possible_duplicate_people('George ', 'Marquiz-Ibarra', '1962-05-28', null, null);
  select * into r from find_possible_duplicate_people('George ', 'Marquiz-Ibarra', '1962-05-28', null, null) limit 1;
  assert r.kind = 'resident' and r.id = '00000000-0000-0000-0000-000000000001', 'george: top match is the resident';
  assert r.strong, 'george: strong';
  assert r.home_or_stage = '#12 Sunrise Care', 'george: home from assignment chain, got ' || coalesce(r.home_or_stage, 'null');
  assert r.display_name = 'George Marquez Ibarra', 'george: display name';
  assert n = 1, 'george: placed lead is not listed separately, got ' || n;
  raise notice 'george: % score %, reasons % — passed', r.display_name, r.match_score, r.match_reasons;
end $$;

-- T5: different names and DOBs -> nothing.
do $$
declare n int;
begin
  select count(*) into n from find_possible_duplicate_people('Beatrice', 'Okonkwo', '1971-12-30', null, null);
  assert n = 0, 'different person: no rows, got ' || n;
  raise notice 'different person: no stop, no warning — passed';
end $$;

-- Accents, case and spaces normalize.
do $$
declare r record;
begin
  select * into r from find_possible_duplicate_people('  hárold ', 'NGUYÉN', '1948-03-09', null, null) limit 1;
  assert r.kind = 'lead' and r.strong and r.home_or_stage = 'Full Assessment', 'accents: open lead strong with stage';
  raise notice 'accents/case/spaces: open lead "%" (%) — passed', r.display_name, r.home_or_stage;
end $$;

-- Particles never make a match ("De La Cruz" vs "De Leon", same DOB, different first name).
do $$
declare n int;
begin
  select count(*) into n from find_possible_duplicate_people('Pedro', 'De Leon', '1950-07-04', null, null) where strong;
  assert n = 0, 'particles: no strong match on "de", got ' || n;
  raise notice 'name particles ignored — passed';
end $$;

-- Blank DOB: exact name is strong (name score >= 0.85); a loose name is not.
do $$
declare s1 boolean; s2 boolean;
begin
  select strong into s1 from find_possible_duplicate_people('Harold', 'Nguyen', null, null, null) where kind = 'lead';
  select bool_or(strong) into s2 from find_possible_duplicate_people('Harry', 'Nguyen', null, null, null);
  assert s1, 'blank DOB: exact name strong';
  assert not coalesce(s2, false), 'blank DOB: loose name not strong';
  raise notice 'blank DOB rule — passed';
end $$;

-- Discharged resident: status, date and home from the completed assignment; soft-deleted and closed_lost excluded.
do $$
declare r record; n int;
begin
  select * into r from find_possible_duplicate_people('Dorothy', 'Whitfield', '1940-02-11', null, null) limit 1;
  assert r.status = 'discharged' and r.discharge_date = '2026-08-15' and r.home_or_stage = '#7 Oak House', 'discharged details';
  select count(*) into n from find_possible_duplicate_people('Soft', 'Deleted', '1955-01-01', null, null);
  assert n = 0, 'soft-deleted resident excluded';
  select count(*) into n from find_possible_duplicate_people('Closed', 'Lostperson', '1949-09-09', null, null);
  assert n = 0, 'closed_lost lead excluded';
  raise notice 'discharged / soft-deleted / closed_lost — passed';
end $$;

-- Exclusion by kind + id.
do $$
declare n int;
begin
  select count(*) into n from find_possible_duplicate_people('Harold', 'Nguyen', '1948-03-09', 'lead', '00000000-0000-0000-0000-00000000000b');
  assert n = 0, 'exclude: own lead excluded';
  raise notice 'exclude kind/id — passed';
end $$;

-- T3a: direct lead insert with no reason is refused (check_violation, hint duplicate_person).
do $$
declare v_state text; v_hint text; v_msg text;
begin
  begin
    insert into lead (first_name, last_name, date_of_birth) values ('George ', 'Marquiz-Ibarra', '1962-05-28');
    raise exception 'insert should have been refused';
  exception when check_violation then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
  end;
  assert v_state = '23514' and v_hint = 'duplicate_person', 'refusal code/hint';
  assert v_msg like '%George Marquez Ibarra%active resident at #12 Sunrise Care%', 'refusal names the match: ' || v_msg;
  raise notice 'T3 refused: % — passed', v_msg;
end $$;

-- T3b: with a reason it saves; reason, matches, who/when and the note are stored.
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
do $$
declare l record;
begin
  insert into lead (first_name, last_name, date_of_birth, notes, duplicate_override_reason)
  values ('George ', 'Marquiz-Ibarra', '1962-05-28', 'Called from St. Mary''s', '  Different man: confirmed with hospital SW  ')
  returning * into l;
  assert l.duplicate_override_reason = 'Different man: confirmed with hospital SW', 'reason trimmed and stored';
  assert jsonb_array_length(l.duplicate_override_matches) = 1
     and l.duplicate_override_matches->0->>'id' = '00000000-0000-0000-0000-000000000001', 'matches stored';
  assert l.duplicate_override_by = '00000000-0000-0000-0000-0000000000a1' and l.duplicate_override_at is not null, 'who/when';
  assert l.notes like 'Called from St. Mary''s%Administrative note — Duplicate check overridden % by Rita Coordinator.%George Marquez Ibarra%Reason given: Different man%',
         'administrative note on lead: ' || l.notes;
  raise notice 'T3 override saved; note: % — passed', replace(l.notes, E'\n', ' | ');
  delete from lead where id = l.id;
end $$;

-- T3c: with app.suppress_duplicate_check on it saves with no reason.
do $$
declare l record;
begin
  perform set_config('app.suppress_duplicate_check', 'on', true);
  insert into lead (first_name, last_name, date_of_birth) values ('George ', 'Marquiz-Ibarra', '1962-05-28') returning * into l;
  assert l.duplicate_override_reason is null and l.duplicate_override_matches is null, 'suppressed: nothing stamped';
  perform set_config('app.suppress_duplicate_check', '', true);
  delete from lead where id = l.id;
  raise notice 'T3 suppress hatch — passed';
end $$;

-- A stray reason with no strong match is cleared; a different person saves untouched.
do $$
declare l record;
begin
  insert into lead (first_name, last_name, date_of_birth, duplicate_override_reason)
  values ('Beatrice', 'Okonkwo', '1971-12-30', 'not needed') returning * into l;
  assert l.duplicate_override_reason is null and l.notes is null, 'stray reason cleared';
  delete from lead where id = l.id;
  raise notice 'no match: saves, stray reason cleared — passed';
end $$;

-- Resident: refused, then saved with a reason + one Administrative resident_note.
do $$
declare v_id uuid; n int; b text;
begin
  begin
    insert into resident (first_name, last_name, date_of_birth, status) values ('Dorothy', 'Whitfeld', '1940-02-11', 'new');
    raise exception 'resident insert should have been refused';
  exception when check_violation then null;
  end;
  insert into resident (first_name, last_name, date_of_birth, status, duplicate_override_reason)
  values ('Dorothy', 'Whitfeld', '1940-02-11', 'new', 'Sister-in-law, same birthday') returning id into v_id;
  select count(*), max(body) into n, b from resident_note where resident_id = v_id and note_type = 'administrative';
  assert n = 1 and b like '%Dorothy Whitfield (DOB 1940-02-11, discharged 2026-08-15 from #7 Oak House)%Reason given: Sister-in-law%', 'resident note: ' || coalesce(b, 'none');
  delete from resident where id = v_id;
  raise notice 'resident refused, then override + note — passed';
end $$;

-- Conversion: a resident created from its own open lead (source_lead_id) is not stopped by that lead.
do $$
declare v_id uuid;
begin
  insert into resident (first_name, last_name, date_of_birth, status, source_lead_id)
  values ('Harold', 'Nguyen', '1948-03-09', 'active', '00000000-0000-0000-0000-00000000000b') returning id into v_id;
  assert (select duplicate_override_reason is null from resident where id = v_id), 'conversion saved without override';
  delete from resident where id = v_id;
  begin
    insert into resident (first_name, last_name, date_of_birth, status) values ('Harold', 'Nguyen', '1948-03-09', 'active');
    raise exception 'without source_lead_id the open lead must stop it';
  exception when check_violation then null;
  end;
  raise notice 'conversion excludes its source lead only — passed';
end $$;

-- Grants: anon cannot call the search.
do $$
begin
  assert not has_function_privilege('anon', 'public.find_possible_duplicate_people(text,text,date,text,uuid)', 'execute'), 'anon has no execute';
  assert has_function_privilege('authenticated', 'public.find_possible_duplicate_people(text,text,date,text,uuid)', 'execute'), 'authenticated can execute';
  raise notice 'grants — passed';
end $$;
