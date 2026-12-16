-- Scorecard core (S3a) run file. Needs the temp tables tu, tmeta, tres from a setup file and 02b_items.sql applied.
-- Every check writes one row to tres (ok, message). Acts through the real `authenticated` / `anon` roles.

create or replace function pg_temp.uid(l text) returns uuid language sql as $$ select uid from tu where label = l $$;
create or replace function pg_temp.fid(k text) returns uuid language sql as $$ select v from tmeta where k = $1 $$;
create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void language plpgsql as $$
begin insert into tres (ok, msg) values (coalesce(p_ok, false), p_name || case when p_detail <> '' then ' :: ' || p_detail else '' end); end $$;

-- run one statement as a login; returns its jsonb, or {"err": sqlstate} when it raised
create or replace function pg_temp.c(p_label text, p_sql text, p_role text default 'authenticated') returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', (select uid from tu where label = p_label), 'role', p_role)::text, true);
  execute 'set local role ' || p_role;
  begin
    execute p_sql into r;
  exception when others then
    reset role; return jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  reset role;
  return r;
end $$;

-- the full answer array for the resident kind: every rated item N/A, the rating-only item 5, then the overrides
create or replace function pg_temp.fill(p_over jsonb) returns jsonb language sql as $$
  select coalesce(jsonb_agg(coalesce(o, b) order by b ->> 'item_code'), '[]'::jsonb)
  from (values
    (jsonb_build_object('item_code', 'ZT-R1', 'status', 'na')), (jsonb_build_object('item_code', 'ZT-R2', 'status', 'na')),
    (jsonb_build_object('item_code', 'ZT-R3', 'status', 'na')), (jsonb_build_object('item_code', 'ZT-R4', 'status', 'na')),
    (jsonb_build_object('item_code', 'ZT-R5', 'status', 'na')), (jsonb_build_object('item_code', 'ZT-R6', 'status', 'na')),
    (jsonb_build_object('item_code', 'ZT-R7', 'rating', 5))) base(b)
  left join lateral (select x as o from jsonb_array_elements(p_over) x where x ->> 'item_code' = b ->> 'item_code' limit 1) ov on true
$$;

-- a submitted walkthrough for home 1 in a given week, built as the owner; p_wt = [{item, status, label}]
create or replace function pg_temp.mkwt(p_week date, p_wt jsonb, p_facility uuid default null, p_status text default 'submitted', p_owner text default 'A') returns uuid language plpgsql as $$
declare w uuid; e jsonb;
begin
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status, submitted_at)
  values (p_facility, p_facility is null, pg_temp.uid(p_owner), gen_random_uuid(), p_week, p_week, p_status, case when p_status = 'submitted' then now() end)
  returning id into w;
  for e in select value from jsonb_array_elements(p_wt) loop
    insert into public.walkthrough_answer (walkthrough_id, item_id, status, resident_label)
    values (w, (select id from public.walkthrough_item where code = e ->> 'item'), e ->> 'status', e ->> 'label');
  end loop;
  return w;
end $$;

-- start + save + submit one scorecard as A on home 1
create or replace function pg_temp.run3(p_week date, p_answers jsonb, p_kind text default 'resident', p_notes text default null) returns jsonb language plpgsql as $$
declare st jsonb; sv jsonb; sb jsonb; sid uuid;
begin
  st := pg_temp.c('A', format('select public.scorecard_start(%L, %L, %L, %L)', pg_temp.fid('f1'), p_kind, p_week, gen_random_uuid()));
  sid := (st -> 'scorecard' ->> 'id')::uuid;
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, p_answers, p_notes));
  sb := pg_temp.c('A', format('select public.scorecard_submit(%L)', sid));
  return jsonb_build_object('start', st, 'save', sv, 'submit', sb, 'id', sid);
end $$;

create table pg_temp.vec (n int, name text, week date, wt jsonb, ans jsonb, e_comp numeric, e_over numeric, e_gap numeric, e_flag boolean, e_cnt int);
insert into pg_temp.vec values
 (1, 'all Met', '2027-03-01', '[{"item":"ZW1","status":"met"},{"item":"ZW2","status":"met"},{"item":"ZW3","status":"met"},{"item":"ZW5","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"met","rating":10},{"item_code":"ZT-R2","status":"met","rating":9},{"item_code":"ZT-R3","status":"met","rating":10},{"item_code":"ZT-R4","status":"met","rating":8},{"item_code":"ZT-R6","status":"met","rating":10},{"item_code":"ZT-R7","rating":9}]',
  10, 9.4, 0.6, false, 5),
 (2, 'mixed, worst of two sources wins (R2)', '2027-03-08', '[{"item":"ZW1","status":"not_met"},{"item":"ZW2","status":"met"},{"item":"ZW3","status":"needs_attention"},{"item":"ZW5","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"not_met","rating":2},{"item_code":"ZT-R2","status":"not_met","rating":1},{"item_code":"ZT-R3","status":"needs_attention","rating":5},{"item_code":"ZT-R4","status":"needs_attention","rating":4},{"item_code":"ZT-R6","status":"met","rating":9}]',
  4.4, 4.2, 0.2, false, 5),
 (3, 'N/A on both sides excluded', '2027-03-15', '[{"item":"ZW1","status":"na"},{"item":"ZW2","status":"met"},{"item":"ZW3","status":"met"},{"item":"ZW5","status":"na"}]',
  '[{"item_code":"ZT-R2","status":"met","rating":10},{"item_code":"ZT-R3","status":"met","rating":9},{"item_code":"ZT-R4","status":"met","rating":8}]',
  10, 9, 1, false, 3),
 (4, 'unanswered source excluded from both means', '2027-03-22', '[{"item":"ZW1","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"met","rating":9},{"item_code":"ZT-R5","status":"needs_attention","rating":3}]',
  10, 9, 1, false, 1),
 (5, 'rating-only row excluded (rating 1) - same scores as vector 1', '2027-03-29', '[{"item":"ZW1","status":"met"},{"item":"ZW2","status":"met"},{"item":"ZW3","status":"met"},{"item":"ZW5","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"met","rating":10},{"item_code":"ZT-R2","status":"met","rating":9},{"item_code":"ZT-R3","status":"met","rating":10},{"item_code":"ZT-R4","status":"met","rating":8},{"item_code":"ZT-R6","status":"met","rating":10},{"item_code":"ZT-R7","rating":1}]',
  10, 9.4, 0.6, false, 5),
 (6, 'gap exactly 3.00 flags (needs reason)', '2027-04-05', '[{"item":"ZW1","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"met","rating":7,"reason":"Photos show it is fine"}]',
  10, 7, 3, true, 1),
 (7, 'gap 2.00 does not flag', '2027-04-12', '[{"item":"ZW1","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"met","rating":8}]', 10, 8, 2, false, 1),
 (8, 'gap 2.67 (three items) does not flag', '2027-04-19', '[{"item":"ZW1","status":"met"},{"item":"ZW3","status":"met"}]',
  '[{"item_code":"ZT-R1","status":"met","rating":8},{"item_code":"ZT-R3","status":"met","rating":8},{"item_code":"ZT-R4","status":"met","rating":7,"reason":"Three weeks old"}]',
  10, 7.67, 2.33, false, 3);

do $vecs$
declare v record; r jsonb; sc jsonb; ok boolean;
begin
  for v in select * from pg_temp.vec order by n loop
    perform pg_temp.mkwt(v.week, v.wt, pg_temp.fid('f1'));
    r := pg_temp.run3(v.week, pg_temp.fill(v.ans));
    sc := r -> 'submit' -> 'scores';
    ok := (r -> 'submit' ->> 'ok')::boolean and (sc ->> 'computed')::numeric = v.e_comp and (sc ->> 'overseer')::numeric = v.e_over
          and (sc ->> 'gap')::numeric = v.e_gap and (sc ->> 'gap_flag')::boolean = v.e_flag and (sc ->> 'counted_items')::int = v.e_cnt;
    perform pg_temp.chk('VECTOR ' || v.n || ' ' || v.name, ok, 'got ' || coalesce(sc::text, (r -> 'submit')::text));
  end loop;
end $vecs$;

-- vector 5 extra: the rating-only row is returned, not scored
do $x$ declare r jsonb; begin
  r := pg_temp.c('A', format('select public.scorecard_get(%L)', (select id from public.scorecard where week_start = '2027-03-29' and kind = 'resident' and overseer_id = pg_temp.uid('A'))));
  perform pg_temp.chk('rating_only list carries R7 rating 1', (r -> 'scores' -> 'rating_only') = '[{"item_code":"ZT-R7","rating":1}]'::jsonb, r::text);
end $x$;

-- vector 9 shared source, worst answer wins on every item it feeds, in two kinds. ZW3 answered met AND not_met (two residents).
do $x$ declare w uuid; r jsonb; rf jsonb; pr jsonb; begin
  perform pg_temp.mkwt('2027-04-26', '[{"item":"ZW3","status":"met","label":"Room 1"},{"item":"ZW3","status":"not_met","label":"Room 2"},{"item":"ZW3","status":"needs_attention","label":"Room 3"}]', pg_temp.fid('f1'));
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'resident', '2027-04-26', gen_random_uuid()));
  rf := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'facility', '2027-04-26', gen_random_uuid()));
  pr := (select e from jsonb_array_elements(r -> 'prefill') e where e ->> 'item_code' = 'ZT-R3');
  perform pg_temp.chk('VECTOR 9a shared source: resident item R3 = not_met (1)', pr ->> 'computed_status' = 'not_met' and (pr ->> 'computed_points')::int = 1, pr::text);
  pr := (select e from jsonb_array_elements(r -> 'prefill') e where e ->> 'item_code' = 'ZT-R4');
  perform pg_temp.chk('VECTOR 9b same source feeds R4 = not_met', pr ->> 'computed_status' = 'not_met', pr::text);
  pr := (select e from jsonb_array_elements(rf -> 'prefill') e where e ->> 'item_code' = 'ZT-F1');
  perform pg_temp.chk('VECTOR 9c same source feeds the facility item = not_met', pr ->> 'computed_status' = 'not_met', pr::text);
  perform pg_temp.chk('VECTOR 9d source_labels = the walkthrough question text', pr -> 'source_labels' = '["Test question three (shared)"]'::jsonb and pr -> 'source_codes' = '["ZW3"]'::jsonb, pr::text);
  perform pg_temp.chk('VECTOR 9e no_walkthrough false when a submitted walkthrough exists', (r ->> 'no_walkthrough')::boolean = false);
end $x$;

-- vector 10: starts_na prefill (R6) and no answer is needed to submit it
do $x$ declare r jsonb; ans text; begin
  perform pg_temp.mkwt('2027-05-03', '[{"item":"ZW1","status":"met"}]', pg_temp.fid('f1'));
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'resident', '2027-05-03', gen_random_uuid()));
  select status into ans from public.scorecard_answer where scorecard_id = (r -> 'scorecard' ->> 'id')::uuid and item_code = 'ZT-R6';
  perform pg_temp.chk('VECTOR 10a starts_na item begins as N/A', ans::text = 'na', coalesce(ans::text, 'null'));
  perform pg_temp.chk('VECTOR 10b ...and its prefill row has no computed status', (select e ->> 'computed_status' from jsonb_array_elements(r -> 'prefill') e where e ->> 'item_code' = 'ZT-R6') is null);
end $x$;

-- vector 11 (addendum A1): no SUBMITTED walkthrough for that home and week (a draft one does not count)
do $x$ declare r jsonb; sc jsonb; begin
  perform pg_temp.mkwt('2027-05-10', '[{"item":"ZW1","status":"not_met"}]', pg_temp.fid('f1'), 'draft');
  r := pg_temp.run3('2027-05-10', pg_temp.fill('[{"item_code":"ZT-R1","status":"met","rating":9},{"item_code":"ZT-R2","status":"needs_attention","rating":5}]'));
  perform pg_temp.chk('VECTOR 11a A1: no_walkthrough true', (r -> 'start' ->> 'no_walkthrough')::boolean);
  perform pg_temp.chk('VECTOR 11b A1: every prefill row computed_status null', not exists (select 1 from jsonb_array_elements(r -> 'start' -> 'prefill') e where e ->> 'computed_status' is not null));
  sc := r -> 'submit' -> 'scores';
  perform pg_temp.chk('VECTOR 11c A1: computed and gap null, flag false', (r -> 'submit' ->> 'ok')::boolean and sc -> 'computed' = 'null'::jsonb and sc -> 'gap' = 'null'::jsonb and (sc ->> 'gap_flag')::boolean = false, sc::text);
end $x$;

-- the rule is read, not hard-coded: change the threshold, the same gap flips
do $x$ declare r jsonb; begin
  perform pg_temp.mkwt('2027-05-17', '[{"item":"ZW1","status":"met"}]', pg_temp.fid('f1'));
  update public.overseer_rule set value = '3.01' where key = 'gap_flag_threshold';
  r := pg_temp.run3('2027-05-17', pg_temp.fill('[{"item_code":"ZT-R1","status":"met","rating":7,"reason":"Seven is what I saw"}]'));
  perform pg_temp.chk('RULE gap 3.00 with threshold 3.01 does not flag', (r -> 'submit' -> 'scores' ->> 'gap')::numeric = 3 and (r -> 'submit' -> 'scores' ->> 'gap_flag')::boolean = false, (r -> 'submit' -> 'scores')::text);
  update public.overseer_rule set value = '3' where key = 'gap_flag_threshold';
end $x$;

-- band edges and reasons (drafts save with warnings, never block)
do $x$ declare st jsonb; sid uuid; sv jsonb; w jsonb; sb jsonb;
  function_dummy int; begin
  st := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'resident', '2027-05-24', gen_random_uuid()));
  sid := (st -> 'scorecard' ->> 'id')::uuid;
  -- edges the bands accept with no reason
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","status":"met","rating":8},{"item_code":"ZT-R2","status":"needs_attention","rating":7},{"item_code":"ZT-R3","status":"needs_attention","rating":3},{"item_code":"ZT-R4","status":"not_met","rating":2}]'));
  perform pg_temp.chk('BANDS 8 (met), 7 and 3 (needs attention), 2 (not met) accepted with no warning', (sv ->> 'ok')::boolean and jsonb_array_length(sv -> 'warnings') = 0, sv::text);
  -- one step outside each band, no reason: refused (warned on save)
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","status":"met","rating":7},{"item_code":"ZT-R2","status":"needs_attention","rating":8},{"item_code":"ZT-R3","status":"needs_attention","rating":2},{"item_code":"ZT-R4","status":"not_met","rating":3}]'));
  perform pg_temp.chk('BANDS 7 (met), 8 and 2 (needs attention), 3 (not met) warn rating_status_disagree',
    (sv ->> 'ok')::boolean and (select count(*) from jsonb_array_elements(sv -> 'warnings') x where x ->> 'code' = 'rating_status_disagree') = 4, sv::text);
  -- 9-character reason refused, 10-character reason accepted
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","status":"met","rating":7,"reason":"123456789"}]'));
  perform pg_temp.chk('REASON 9 characters -> reason_too_short', exists (select 1 from jsonb_array_elements(sv -> 'warnings') x where x ->> 'code' = 'reason_too_short'), sv::text);
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","status":"met","rating":7,"reason":"1234567890"}]'));
  perform pg_temp.chk('REASON 10 characters -> no warning', jsonb_array_length(sv -> 'warnings') = 0, sv::text);
  -- warnings that never block: unknown item, rating 11, bad status, status on a rating-only item
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"NOPE","status":"met"},{"item_code":"ZT-R2","rating":11},{"item_code":"ZT-R3","status":"bogus"},{"item_code":"ZT-R7","status":"met"}]'));
  perform pg_temp.chk('SAVE never blocks: unknown_item, rating_out_of_range, status_not_allowed x2 as warnings',
    (sv ->> 'ok')::boolean
    and (select array_agg(distinct x ->> 'code') from jsonb_array_elements(sv -> 'warnings') x) @> array['rating_out_of_range','status_not_allowed','unknown_item']
    and (select count(*) from jsonb_array_elements(sv -> 'warnings') x where x ->> 'code' = 'status_not_allowed') = 2, sv::text);
  -- submit returns the blockers list with the contract codes
  sb := pg_temp.c('A', format('select public.scorecard_submit(%L)', sid));
  perform pg_temp.chk('SUBMIT blockers: code blockers + item codes (R5, R6 are not blockers: R6 starts N/A; R5, R7 missing)',
    (sb ->> 'ok')::boolean = false and sb ->> 'code' = 'blockers' and (sb -> 'blockers') @> '[{"item_code":"ZT-R5","code":"answer_missing"},{"item_code":"ZT-R7","code":"answer_missing"}]'::jsonb, sb::text);
  -- notes box
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[]', 'Notes about the week'));
  perform pg_temp.chk('NOTES saved through p_notes', (select notes from public.scorecard where id = sid) = 'Notes about the week');
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[]', repeat('x', 2001)));
  perform pg_temp.chk('NOTES over 2000 characters warn and are not saved', (select notes from public.scorecard where id = sid) = 'Notes about the week' and jsonb_array_length(sv -> 'warnings') = 1, sv::text);
  -- NULL leaves the notes as they are
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[]', null));
  perform pg_temp.chk('NOTES NULL p_notes leaves the notes unchanged', (select notes from public.scorecard where id = sid) = 'Notes about the week' and (sv ->> 'ok')::boolean and jsonb_array_length(sv -> 'warnings') = 0, sv::text);
  -- a value of only spaces is blank: it clears the notes (stored as NULL)
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[]', '     '));
  perform pg_temp.chk('NOTES spaces-only clears the notes (NULL, not spaces)', (select notes from public.scorecard where id = sid) is null and (sv ->> 'ok')::boolean and jsonb_array_length(sv -> 'warnings') = 0, sv::text);
  -- an empty string clears them too
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[]', 'Second note'));
  perform pg_temp.chk('NOTES set again after a clear', (select notes from public.scorecard where id = sid) = 'Second note');
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[]', ''));
  perform pg_temp.chk('NOTES empty string clears the notes (NULL)', (select notes from public.scorecard where id = sid) is null and (sv ->> 'ok')::boolean and jsonb_array_length(sv -> 'warnings') = 0, sv::text);
  -- an over-2000-character note warns, and the answers sent in the same call are still saved
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[{"item_code":"ZT-R1","status":"met","rating":9}]', 'Kept note'));
  sv := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, '[{"item_code":"ZT-R1","status":"met","rating":10}]', repeat('x', 2001)));
  perform pg_temp.chk('NOTES over 2000 with answers: the call returns ok with one invalid_value warning and saved = 1',
    (sv ->> 'ok')::boolean and (sv ->> 'saved')::int = 1 and jsonb_array_length(sv -> 'warnings') = 1 and sv -> 'warnings' -> 0 ->> 'code' = 'invalid_value', sv::text);
  perform pg_temp.chk('NOTES over 2000 with answers: the answer in the same call is saved (rating 10)',
    (select rating from public.scorecard_answer where scorecard_id = sid and item_code = 'ZT-R1') = 10);
  perform pg_temp.chk('NOTES over 2000 with answers: the notes are left as they were',
    (select notes from public.scorecard where id = sid) = 'Kept note');
end $x$;

-- window closed before the portal opens; the draft is kept
do $x$ declare r jsonb; sid uuid; begin
  perform pg_temp.mkwt('2027-05-31', '[{"item":"ZW1","status":"met"}]', pg_temp.fid('f1'));
  update public.overseer_portal_settings set value = to_char(public.overseer__today() + 1, 'YYYY-MM-DD') where key = 'portal_opens_on';
  r := pg_temp.run3('2027-05-31', pg_temp.fill('[{"item_code":"ZT-R1","status":"met","rating":9}]'));
  perform pg_temp.chk('SUBMIT before the portal opens -> window_closed (draft kept)', r -> 'submit' ->> 'code' = 'window_closed' and (select status from public.scorecard where id = (r ->> 'id')::uuid) = 'draft', (r -> 'submit')::text);
  update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
end $x$;

-- uniqueness, idempotence, Monday rule, resubmit
do $x$ declare k uuid := gen_random_uuid(); a jsonb; b jsonb; c jsonb; d jsonb; e jsonb; sid uuid; begin
  a := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'staff', '2027-06-07', k));
  b := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'staff', '2027-06-07', k));
  perform pg_temp.chk('START same client_key returns the same scorecard', a -> 'scorecard' ->> 'id' = b -> 'scorecard' ->> 'id' and (b ->> 'ok')::boolean);
  c := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'staff', '2027-06-07', gen_random_uuid()));
  perform pg_temp.chk('START a second key for the same home, kind and week -> already_exists', c ->> 'code' = 'already_exists', c::text);
  d := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'staff', '2027-06-09', gen_random_uuid()));
  perform pg_temp.chk('START a Wednesday week_start -> wrong_week', d ->> 'code' = 'wrong_week', d::text);
  sid := (a -> 'scorecard' ->> 'id')::uuid;
  update public.scorecard set status = 'cancelled' where id = sid;
  e := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', pg_temp.fid('f1'), 'staff', '2027-06-07', gen_random_uuid()));
  perform pg_temp.chk('a cancelled scorecard frees the home, kind and week', (e ->> 'ok')::boolean and e -> 'scorecard' ->> 'id' <> sid::text, e::text);
  begin
    insert into public.scorecard (facility_id, overseer_id, kind, week_start, client_key) values (pg_temp.fid('f1'), pg_temp.uid('A'), 'staff', '2027-06-07', gen_random_uuid());
    perform pg_temp.chk('DB unique index refuses a second live scorecard', false);
  exception when unique_violation then perform pg_temp.chk('DB unique index refuses a second live scorecard', true); end;
  begin
    insert into public.scorecard (facility_id, overseer_id, kind, week_start, client_key) values (pg_temp.fid('f1'), pg_temp.uid('A'), 'staff', '2027-06-08', gen_random_uuid());
    perform pg_temp.chk('DB refuses a non-Monday week_start', false);
  exception when check_violation then perform pg_temp.chk('DB refuses a non-Monday week_start', true); end;
  -- resubmit
  perform pg_temp.mkwt('2027-06-14', '[{"item":"ZW1","status":"met"}]', pg_temp.fid('f1'));
  a := pg_temp.run3('2027-06-14', '[{"item_code":"ZT-S1","status":"met","rating":9}]', 'staff');
  b := pg_temp.c('A', format('select public.scorecard_submit(%L)', a ->> 'id'));
  perform pg_temp.chk('SUBMIT twice returns already_submitted true with the same scores', (a -> 'submit' ->> 'ok')::boolean and (b ->> 'already_submitted')::boolean and b -> 'scores' = a -> 'submit' -> 'scores', b::text);
  c := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', a ->> 'id', '[{"item_code":"ZT-S1","rating":3}]'));
  perform pg_temp.chk('SAVE after submit -> already_submitted', c ->> 'code' = 'already_submitted', c::text);
end $x$;

-- access grid (real roles)
do $x$ declare r jsonb; sid uuid; sidp uuid; k text; f1 uuid := pg_temp.fid('f1'); f2 uuid := pg_temp.fid('f2'); wk date := '2027-08-02'; lbl text; begin
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'resident', wk, gen_random_uuid()));
  perform pg_temp.chk('GRID overseer A starts on her own home', (r ->> 'ok')::boolean);
  sid := (r -> 'scorecard' ->> 'id')::uuid;
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f2, 'resident', wk, gen_random_uuid()));
  perform pg_temp.chk('GRID overseer A is refused on B''s home (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('B', format('select public.scorecard_get(%L)', sid));
  perform pg_temp.chk('GRID overseer B cannot read A''s scorecard (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('B', format('select public.scorecard_list_for_home(%L)', f1));
  perform pg_temp.chk('GRID overseer B cannot list A''s home (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('A', format('select public.scorecard_get(%L)', sid));
  perform pg_temp.chk('GRID overseer A reads her own scorecard', (r ->> 'ok')::boolean);
  r := pg_temp.c('lead', format('select public.scorecard_get(%L)', sid));
  perform pg_temp.chk('GRID leadership reads any real scorecard', (r ->> 'ok')::boolean, r::text);
  r := pg_temp.c('lead', format('select public.scorecard_list_for_home(%L)', f1));
  perform pg_temp.chk('GRID leadership lists any home', (r ->> 'ok')::boolean and jsonb_array_length(r -> 'scorecards') >= 1);
  r := pg_temp.c('lead', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'facility', wk, gen_random_uuid()));
  perform pg_temp.chk('GRID leadership start refused (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('lead', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","rating":5}]'));
  perform pg_temp.chk('GRID leadership save refused (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('lead', format('select public.scorecard_submit(%L)', sid));
  perform pg_temp.chk('GRID leadership submit refused (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('B', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","rating":5}]'));
  perform pg_temp.chk('GRID another overseer cannot save A''s scorecard (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('B', format('select public.scorecard_submit(%L)', sid));
  perform pg_temp.chk('GRID another overseer cannot submit A''s scorecard (42501)', r ->> 'err' = '42501', r::text);
  foreach lbl in array array['care', 'hadm', 'out'] loop
    r := pg_temp.c(lbl, format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'resident', wk, gen_random_uuid()));
    perform pg_temp.chk('GRID ' || lbl || ' start refused (42501)', r ->> 'err' = '42501', r::text);
    r := pg_temp.c(lbl, format('select public.scorecard_get(%L)', sid));
    perform pg_temp.chk('GRID ' || lbl || ' get refused (42501)', r ->> 'err' = '42501', r::text);
    r := pg_temp.c(lbl, format('select public.scorecard_list_for_home(%L)', f1));
    perform pg_temp.chk('GRID ' || lbl || ' list refused (42501)', r ->> 'err' = '42501', r::text);
    r := pg_temp.c(lbl, 'select public.scorecard_items_list()');
    perform pg_temp.chk('GRID ' || lbl || ' items list refused (42501)', r ->> 'err' = '42501', r::text);
    r := pg_temp.c(lbl, format('select public.scorecard_week_overview(%L)', wk));
    perform pg_temp.chk('GRID ' || lbl || ' week overview refused (42501)', r ->> 'err' = '42501', r::text);
  end loop;
  r := pg_temp.c('A', format('select public.scorecard_week_overview(%L)', wk));
  perform pg_temp.chk('GRID overseer cannot read the week overview (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('lead', format('select public.scorecard_week_overview(%L)', wk));
  perform pg_temp.chk('GRID leadership reads the week overview; home 1 shows the resident scorecard',
    (r ->> 'ok')::boolean and (select (h -> 'kinds' -> 'resident' ->> 'id') = sid::text from jsonb_array_elements(r -> 'homes') h where h ->> 'facility_id' = f1::text), left(r::text, 300));
  r := pg_temp.c('lead', format('select public.scorecard_week_overview(%L)', '2027-08-03'));
  perform pg_temp.chk('week overview on a non-Monday -> wrong_week', r ->> 'code' = 'wrong_week', r::text);
  -- anon cannot execute anything
  for k in select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('scorecard_items_list','scorecard_start','scorecard_save','scorecard_submit','scorecard_get','scorecard_list_for_home','scorecard_week_overview') loop
    perform pg_temp.chk('ANON cannot execute ' || k, not has_function_privilege('anon', (select oid from pg_proc where proname = k and pronamespace = 'public'::regnamespace), 'execute'));
  end loop;
  r := pg_temp.c('out', format('select public.scorecard_get(%L)', sid), 'anon');
  perform pg_temp.chk('ANON call is refused by the database (42501)', r ->> 'err' = '42501', r::text);

  -- Practice: nothing visible to anyone else
  r := pg_temp.c('A', format('select public.scorecard_start(null,%L,%L,%L)', 'resident', wk, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE overseer A (practice access) starts a practice scorecard', (r ->> 'ok')::boolean and (r -> 'scorecard' ->> 'is_practice')::boolean, r::text);
  sidp := (r -> 'scorecard' ->> 'id')::uuid;
  r := pg_temp.c('B', format('select public.scorecard_start(null,%L,%L,%L)', 'resident', wk, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE overseer B without practice access is refused (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('lead', format('select public.scorecard_get(%L)', sidp));
  perform pg_temp.chk('PRACTICE leadership cannot read it (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('B', format('select public.scorecard_get(%L)', sidp));
  perform pg_temp.chk('PRACTICE another overseer cannot read it (42501)', r ->> 'err' = '42501', r::text);
  r := pg_temp.c('lead', format('select public.scorecard_week_overview(%L)', wk));
  perform pg_temp.chk('PRACTICE is not in the leadership week overview', not (r::text like '%' || sidp::text || '%'));
  r := pg_temp.c('A', format('select public.scorecard_list_for_home(%L)', f1));
  perform pg_temp.chk('PRACTICE is not in a home''s list', not (r::text like '%' || sidp::text || '%'));
  r := pg_temp.c('A', 'select public.scorecard_list_for_home(null)');
  perform pg_temp.chk('PRACTICE owner lists her practice scorecards', (r -> 'scorecards') @> jsonb_build_array(jsonb_build_object('id', sidp)) or r::text like '%' || sidp::text || '%', left(r::text, 200));
  r := pg_temp.c('A', format('select public.scorecard_start(null,%L,%L,%L)', 'resident', wk, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE allows another practice scorecard in the same week (no uniqueness)', (r ->> 'ok')::boolean, r::text);
end $x$;

-- items list, internals
do $x$ declare r jsonb; begin
  r := pg_temp.c('A', 'select public.scorecard_items_list(''resident'')');
  perform pg_temp.chk('ITEMS list for a kind: 7 test items, R2 carries two sources',
    jsonb_array_length(r -> 'items') = 7 and (select jsonb_array_length(i -> 'sources') = 2 from jsonb_array_elements(r -> 'items') i where i ->> 'code' = 'ZT-R2'), left(r::text, 200));
  r := pg_temp.c('A', 'select public.scorecard_items_list(''bogus'')');
  perform pg_temp.chk('ITEMS bad kind raises 22023', r ->> 'err' = '22023', r::text);
  perform pg_temp.chk('INTERNAL overseer__scorecard_due: Friday of the week', public.overseer__scorecard_due('2027-03-03') = '2027-03-05'::date);
  perform pg_temp.chk('INTERNAL due moves back when Friday is a holiday (12/25/2026 -> 12/24)', public.overseer__scorecard_due('2026-12-21') = '2026-12-24'::date, public.overseer__scorecard_due('2026-12-21')::text);
  perform pg_temp.chk('INTERNAL late days: 0 before the start-week rule', public.overseer_late_work_days('2026-12-11', '2026-12-18') = 0);
  perform pg_temp.chk('INTERNAL late days after the rule: due Fri 12/18, on Wed 12/23 = 3', public.overseer_late_work_days('2026-12-18', '2026-12-23') = 3);
  perform pg_temp.chk('INTERNAL late days skip the holiday: on Mon 12/28 = 5', public.overseer_late_work_days('2026-12-18', '2026-12-28') = 5, public.overseer_late_work_days('2026-12-18', '2026-12-28')::text);
  perform pg_temp.chk('INTERNAL late days: not late on the due date', public.overseer_late_work_days('2026-12-18', '2026-12-18') = 0);
  perform pg_temp.chk('INTERNAL walkthrough_latest_answer returns basis monday', (select basis from public.walkthrough_latest_answer((select id from public.walkthrough_answer limit 1))) = 'monday');
  perform public.overseer__scorecard_after_submit(gen_random_uuid());
  perform pg_temp.chk('INTERNAL after_submit is a no-op (returns, changes nothing)', true);
end $x$;

-- tables and functions are locked
do $x$ declare t text; f record; n int; begin
  foreach t in array array['scorecard_item', 'scorecard_item_source', 'scorecard', 'scorecard_answer'] loop
    perform pg_temp.chk('TABLE ' || t || ' row security on', (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass));
    perform pg_temp.chk('TABLE ' || t || ' has no policy', not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t));
    perform pg_temp.chk('TABLE ' || t || ' no privilege for anon or authenticated',
      not exists (select 1 from unnest(array['anon', 'authenticated']) rl, unnest(array['select','insert','update','delete','truncate','references','trigger']) pv
                  where has_table_privilege(rl, ('public.' || t)::regclass, pv)));
  end loop;
  for f in select p.oid, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
       and (p.proname like 'scorecard\_%' or p.proname in ('overseer__rule','overseer__scorecard_due','overseer_late_work_days','walkthrough_latest_answer','overseer__scorecard_after_submit')
            or p.proname like 'overseer\_\_scorecard\_%' or p.proname like 'overseer\_\_sc\_%') loop
    perform pg_temp.chk('FUNCTION ' || f.proname || ' definer, PUBLIC and anon revoked',
      (select prosecdef from pg_proc where oid = f.oid)
      and not has_function_privilege('anon', f.oid, 'execute')
      and not exists (select 1 from pg_proc p2, aclexplode(coalesce(p2.proacl, acldefault('f', p2.proowner))) a where p2.oid = f.oid and a.grantee = 0));
  end loop;
  perform pg_temp.chk('INTERNAL functions are not executable by authenticated',
    not has_function_privilege('authenticated', 'public.overseer__scorecard_due(date)', 'execute')
    and not has_function_privilege('authenticated', 'public.overseer_late_work_days(date,date)', 'execute')
    and not has_function_privilege('authenticated', 'public.walkthrough_latest_answer(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.overseer__scorecard_after_submit(uuid)', 'execute'));
  select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('scorecard_items_list','scorecard_start','scorecard_save','scorecard_submit','scorecard_get','scorecard_list_for_home','scorecard_week_overview')
     and has_function_privilege('authenticated', p.oid, 'execute');
  perform pg_temp.chk('the 7 client functions are executable by authenticated', n = 7, n::text);
end $x$;
