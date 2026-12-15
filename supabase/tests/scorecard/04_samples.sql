-- Records real responses of the functions as a login would see them, for the screen builder to compare its stub against.
-- Run from the repository root (the \o paths are relative). Needs the setup, items and run files before it in the same session.
create temp table tsamp (name text primary key, j jsonb);
do $s$
declare
  f1 uuid := pg_temp.fid('f1'); wk date := '2027-09-06'; r jsonb; sid uuid; w date := '2027-09-13';
begin
  perform pg_temp.mkwt(wk, '[{"item":"ZW1","status":"met"},{"item":"ZW2","status":"needs_attention"},{"item":"ZW3","status":"met","label":"Room 1"},{"item":"ZW3","status":"not_met","label":"Room 2"},{"item":"ZW5","status":"met"}]', f1);
  r := pg_temp.c('A', format('select public.scorecard_items_list(%L)', 'resident'));            insert into tsamp values ('items_list_resident', r);
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'resident', wk, '11111111-1111-1111-1111-111111111111'::uuid));
  insert into tsamp values ('start_with_walkthrough', r); sid := (r -> 'scorecard' ->> 'id')::uuid;
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'resident', wk, '22222222-2222-2222-2222-222222222222'::uuid)); insert into tsamp values ('start_already_exists', r);
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'resident', wk + 2, gen_random_uuid())); insert into tsamp values ('start_wrong_week', r);
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'facility', w, gen_random_uuid())); insert into tsamp values ('start_no_walkthrough', r);
  r := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb)', sid, '[{"item_code":"ZT-R1","status":"met","rating":6},{"item_code":"ZT-R2","status":"needs_attention","rating":5,"reason":"Short"},{"item_code":"NOPE","rating":3}]'));
  insert into tsamp values ('save_with_warnings', r);
  r := pg_temp.c('A', format('select public.scorecard_submit(%L)', sid)); insert into tsamp values ('submit_blockers', r);
  r := pg_temp.c('A', format('select public.scorecard_save(%L, %L::jsonb, %L)', sid, pg_temp.fill('[{"item_code":"ZT-R1","status":"met","rating":9},{"item_code":"ZT-R2","status":"needs_attention","rating":6},{"item_code":"ZT-R3","status":"not_met","rating":1},{"item_code":"ZT-R4","status":"not_met","rating":2},{"item_code":"ZT-R6","status":"met","rating":10},{"item_code":"ZT-R7","rating":8}]'), 'Looks fine overall.'));
  insert into tsamp values ('save_clean', r);
  r := pg_temp.c('A', format('select public.scorecard_get(%L)', sid)); insert into tsamp values ('get_draft', r);
  r := pg_temp.c('A', format('select public.scorecard_submit(%L)', sid)); insert into tsamp values ('submit_ok', r);
  r := pg_temp.c('A', format('select public.scorecard_submit(%L)', sid)); insert into tsamp values ('submit_already_submitted', r);
  r := pg_temp.c('A', format('select public.scorecard_get(%L)', sid)); insert into tsamp values ('get_submitted', r);
  r := pg_temp.c('A', format('select public.scorecard_list_for_home(%L, %L)', f1, wk)); insert into tsamp values ('list_for_home', r);
  r := pg_temp.c('lead', format('select public.scorecard_week_overview(%L)', wk)); insert into tsamp values ('week_overview', r);
  r := pg_temp.c('B', format('select public.scorecard_get(%L)', sid)); insert into tsamp values ('refused_42501', r);
  update public.overseer_portal_settings set value = to_char(public.overseer__today() + 1, 'YYYY-MM-DD') where key = 'portal_opens_on';
  r := pg_temp.c('A', format('select public.scorecard_start(%L,%L,%L,%L)', f1, 'staff', wk, gen_random_uuid()));
  r := pg_temp.c('A', format('select public.scorecard_submit(%L)', (r -> 'scorecard' ->> 'id')::uuid)); insert into tsamp values ('submit_window_closed', r);
  update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
end $s$;
\t on
\a
\o supabase/tests/scorecard/samples/items_list_resident.json
select jsonb_pretty(j) from tsamp where name = 'items_list_resident';
\o supabase/tests/scorecard/samples/start_with_walkthrough.json
select jsonb_pretty(j) from tsamp where name = 'start_with_walkthrough';
\o supabase/tests/scorecard/samples/start_no_walkthrough.json
select jsonb_pretty(j) from tsamp where name = 'start_no_walkthrough';
\o supabase/tests/scorecard/samples/start_already_exists.json
select jsonb_pretty(j) from tsamp where name = 'start_already_exists';
\o supabase/tests/scorecard/samples/start_wrong_week.json
select jsonb_pretty(j) from tsamp where name = 'start_wrong_week';
\o supabase/tests/scorecard/samples/save_with_warnings.json
select jsonb_pretty(j) from tsamp where name = 'save_with_warnings';
\o supabase/tests/scorecard/samples/save_clean.json
select jsonb_pretty(j) from tsamp where name = 'save_clean';
\o supabase/tests/scorecard/samples/submit_blockers.json
select jsonb_pretty(j) from tsamp where name = 'submit_blockers';
\o supabase/tests/scorecard/samples/submit_ok.json
select jsonb_pretty(j) from tsamp where name = 'submit_ok';
\o supabase/tests/scorecard/samples/submit_already_submitted.json
select jsonb_pretty(j) from tsamp where name = 'submit_already_submitted';
\o supabase/tests/scorecard/samples/get_draft.json
select jsonb_pretty(j) from tsamp where name = 'get_draft';
\o supabase/tests/scorecard/samples/get_submitted.json
select jsonb_pretty(j) from tsamp where name = 'get_submitted';
\o supabase/tests/scorecard/samples/list_for_home.json
select jsonb_pretty(j) from tsamp where name = 'list_for_home';
\o supabase/tests/scorecard/samples/week_overview.json
select jsonb_pretty(j) from tsamp where name = 'week_overview';
\o supabase/tests/scorecard/samples/refused_42501.json
select jsonb_pretty(j) from tsamp where name = 'refused_42501';
\o supabase/tests/scorecard/samples/submit_window_closed.json
select jsonb_pretty(j) from tsamp where name = 'submit_window_closed';
\o
\a
\t off
