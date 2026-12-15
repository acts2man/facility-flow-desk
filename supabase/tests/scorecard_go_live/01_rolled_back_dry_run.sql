-- Friday scorecard go-live: ROLLED-BACK dry run on the LIVE database, by real role. Nothing is kept.
-- THIS IS PROVEN WHEN, inside one batch that always ends in RAISE EXCEPTION (so it rolls back), the report below shows on real rows that
--   (1) the home-5 test login starts, saves and submits ONE resident scorecard for the week of 2026-12-07, with the answers read from that
--       week's submitted walkthrough (one is inserted INSIDE this batch for home 5, which has none on live; it is rolled back too),
--   (2) leadership (executive director, home director, team lead) reads the submitted scorecard and cannot write it,
--   (3) an overseer cannot read, start, save or submit another overseer's home; an overseer who shares a home (added inside the batch)
--       can read it and cannot write it, and
--   (4) overseer_duty_engine(true, ...) lists only the four active overseers' 14 homes, never home 5, never a home with no overseer.
-- It changes no switch (page_open.scorecard, duty_alerts_enabled, email_test_mode, cron job 79 are only READ), sends nothing, and the
-- engine is called with p_dry_run = true. Run it as ONE call: pure SQL, no transaction statement. The report comes back in the error text.
-- It prints no resident name and no email address. Overseer names are first name + last initial.

create schema proof_t;
create table proof_t.r (n serial primary key, label text not null, status text not null, detail text);
create table proof_t.out (n serial primary key, section text not null, label text not null, data jsonb);
create table proof_t.ctx (k text primary key, v text);

create function proof_t.put(p_section text, p_label text, p_data jsonb) returns void language sql as $$
  insert into proof_t.out (section, label, data) values (p_section, p_label, p_data)
$$;
create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;
create function proof_t.c(p_k text) returns text language sql as $$ select v from proof_t.ctx where k = p_k $$;
create function proof_t.as_user(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true),
         set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true)
$$;
create function proof_t.try(p_uid uuid, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare v text; st text;
begin
  perform proof_t.as_user(p_uid);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v;
    execute 'reset role';
    return 'ok:' || coalesce(v, '');
  exception when others then
    get stacked diagnostics st = returned_sqlstate;
    execute 'reset role';
    return 'err:' || st;
  end;
end $$;
create function proof_t.j(p text) returns jsonb language sql as $$ select case when p like 'ok:%' then substr(p, 4)::jsonb end $$;
create function proof_t.counts() returns jsonb language sql as $$
  select jsonb_build_object('task', (select count(*) from public.task), 'system_alert', (select count(*) from public.system_alert),
    'communication_thread', (select count(*) from public.communication_thread), 'communication_message', (select count(*) from public.communication_message),
    'scorecard', (select count(*) from public.scorecard), 'scorecard_answer', (select count(*) from public.scorecard_answer))
$$;

-- ------------------------------------------------------------------------------------------------------------------ setup (owner)
do $fx$
declare v_t uuid; v_home5 uuid; v_wid uuid; v_d uuid; v_home4 uuid; v_l uuid; r record;
begin
  -- the home-5 test login, found the way the engine finds it (md5 of the address), never by the address itself
  select up.id into v_t from public.user_profile up where md5(lower(btrim(coalesce(up.email, '')))) = '445ec7f70855f15de1b5cd70e889e21e';
  select f.id into v_home5 from public.facility f where f.home_number = '5' and f.facility_type = 'main' and f.status = 'active';
  if v_t is null or v_home5 is null then raise exception 'FIXTURE: the test login or home 5 was not found. Nothing was checked.'; end if;
  insert into proof_t.ctx values ('t', v_t::text), ('home5', v_home5::text), ('week', '2026-12-07');

  -- a real overseer who owns home 4, and another real overseer who does NOT hold home 4 or 5
  select f.id into v_home4 from public.facility f where f.home_number = '4' and f.facility_type = 'main' and f.status = 'active';
  select up.id into v_d from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
    join public.user_facility_access u on (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
   where u.facility_id = v_home4 and coalesce(up.is_active, false) order by up.id limit 1;
  select up.id into v_l from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
   where coalesce(up.is_active, false) and up.id not in (v_t, v_d)
     and not exists (select 1 from public.user_facility_access u where (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email)) and u.facility_id in (v_home4, v_home5))
   order by up.id limit 1;
  if v_d is null or v_l is null or v_home4 is null then raise exception 'FIXTURE: home 4 overseer or a second overseer was not found. Nothing was checked.'; end if;
  insert into proof_t.ctx values ('home4', v_home4::text), ('d', v_d::text), ('l', v_l::text);

  -- one login per leadership role (active), the same way the earlier proof picks them
  for r in select x.role, s.id from (values ('executive_director'), ('home_director'), ('compliance_manager')) x(role)
             cross join lateral (select up.id from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                                  where fa.assigned_role = x.role and coalesce(up.is_active, false) order by (up.role = 'admin'), up.created_at, up.id limit 1) s
  loop insert into proof_t.ctx values ('lead_' || r.role, r.id::text); end loop;

  -- home 5 has no submitted walkthrough for 2026-12-07 on live: add one INSIDE this batch (rolled back with it), answering every
  -- walkthrough question a scorecard item reads: first one not met, second needs attention, the rest met.
  insert into proof_t.ctx values ('counts_start', proof_t.counts()::text);
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status, submitted_at)
  values (v_home5, false, v_t, gen_random_uuid(), date '2026-12-07', date '2026-12-07', 'submitted', now()) returning id into v_wid;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status)
  select v_wid, w.id, case x.rn when 1 then 'not_met' when 2 then 'needs_attention' else 'met' end
    from (select s.walkthrough_item_code, row_number() over (order by s.walkthrough_item_code) rn from (select distinct walkthrough_item_code from public.scorecard_item_source) s) x
    join public.walkthrough_item w on w.code = x.walkthrough_item_code;
  insert into proof_t.ctx values ('wid', v_wid::text);
  insert into proof_t.ctx values ('counts_before', proof_t.counts()::text);
end $fx$;

-- ------------------------------------------------------------------------------------------------------------------ run
do $run$
declare
  t uuid := proof_t.c('t')::uuid; home5 uuid := proof_t.c('home5')::uuid; home4 uuid := proof_t.c('home4')::uuid;
  d uuid := proof_t.c('d')::uuid; l uuid := proof_t.c('l')::uuid; wk date := date '2026-12-07';
  lead_roles text[] := array['executive_director', 'home_director', 'compliance_manager'];
  v text; j jsonb; sid uuid; sid_fac uuid; sid_d uuid; lr text; lu uuid; n int; sc public.scorecard;
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid(); k4 uuid := gen_random_uuid();
  ans text := '[{"item_code":"RES-1","status":"met","rating":9},{"item_code":"RES-2","status":"met","rating":9},{"item_code":"RES-3","status":"met","rating":9},{"item_code":"RES-4","status":"met","rating":9},{"item_code":"RES-5","status":"met","rating":9},{"item_code":"RES-6","status":"met","rating":9},{"item_code":"RES-7","rating":8}]';
  cnt_before jsonb; cnt_after jsonb;
begin
  -- the switches, READ ONLY
  perform proof_t.put('switches', 'read-only, unchanged', (select jsonb_object_agg(key, value) from public.overseer_rule
     where key in ('page_open.scorecard', 'page_open.report', 'duty_alerts_enabled', 'email_test_mode', 'late_flags_start_week', 'walkthrough_late_start_week', 'mar_check_first_week', 'late_alert_hour')));
  perform proof_t.put('switches', 'cron job 79', (select jsonb_build_object('active', active, 'schedule', schedule) from cron.job where jobid = 79));
  perform proof_t.put('switches', 'portal_opens_on', to_jsonb((select value from public.overseer_portal_settings where key = 'portal_opens_on')));

  -- (1) the test login: start, save, submit ONE resident scorecard for the week of 2026-12-07
  perform proof_t.put('fixture', 'row counts before the fixture walkthrough was inserted, and after (the insert itself makes no task or alert)',
    jsonb_build_object('before', proof_t.c('counts_start')::jsonb, 'after', proof_t.c('counts_before')::jsonb));
  perform proof_t.put('fixture', 'walkthrough inserted for home 5 (rolled back)', (select to_jsonb(w) from public.walkthrough w where w.id = proof_t.c('wid')::uuid));
  perform proof_t.put('fixture', 'walkthrough answers inserted', jsonb_build_object('count', (select count(*) from public.walkthrough_answer where walkthrough_id = proof_t.c('wid')::uuid),
     'by_status', (select jsonb_object_agg(status, c) from (select status, count(*) c from public.walkthrough_answer where walkthrough_id = proof_t.c('wid')::uuid group by 1) z)));
  v := proof_t.try(t, 'select public.scorecard_items_list(''resident'')::text');
  perform proof_t.ok('1: the test login lists the 7 resident items', jsonb_array_length(proof_t.j(v) -> 'items') = 7, v);
  perform proof_t.put('1 start', 'scorecard_items_list(resident): codes', (select jsonb_agg(e ->> 'code' order by (e ->> 'sort')::int) from jsonb_array_elements(proof_t.j(v) -> 'items') e));

  v := proof_t.try(t, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', home5, wk, k1));
  j := proof_t.j(v); sid := (j -> 'scorecard' ->> 'id')::uuid;
  perform proof_t.put('1 start', 'scorecard_start answer', j);
  perform proof_t.ok('1: start answers ok, draft, for home 5, week 2026-12-07, due Friday 2026-12-11',
    (j ->> 'ok')::boolean and j -> 'scorecard' ->> 'status' = 'draft' and (j -> 'scorecard' ->> 'facility_id')::uuid = home5
    and j -> 'scorecard' ->> 'week_start' = '2026-12-07' and j -> 'scorecard' ->> 'due_date' = '2026-12-11', v);
  perform proof_t.ok('1: it sees the walkthrough (no_walkthrough false) and prefills 7 items, "Based on Monday''s answers"',
    (j ->> 'no_walkthrough')::boolean is false and jsonb_array_length(j -> 'prefill') = 7
    and (select count(*) from jsonb_array_elements(j -> 'prefill') e where e ->> 'computed_status' is not null) >= 1, v);
  perform proof_t.ok('1: the rule text behind the label is exactly "Based on Monday''s answers"',
    (select value #>> '{}' from public.overseer_rule where key = 'basis_label_monday') = 'Based on Monday''s answers',
    coalesce((select value #>> '{}' from public.overseer_rule where key = 'basis_label_monday'), 'no such rule'));
  perform proof_t.put('1 start', 'basis_label_monday rule', (select value from public.overseer_rule where key = 'basis_label_monday'));
  perform proof_t.put('1 start', 'scorecard row after start (every column)', (select to_jsonb(s) from public.scorecard s where s.id = sid));
  perform proof_t.put('1 start', 'scorecard_answer rows after start (prefill is stored here)', (select jsonb_agg(to_jsonb(a) order by a.item_code) from public.scorecard_answer a where a.scorecard_id = sid));

  v := proof_t.try(t, format('select public.scorecard_submit(%L)::text', sid));
  perform proof_t.ok('1: submitting before any answer is refused with the 7 missing items, and stays a draft',
    proof_t.j(v) ->> 'code' = 'blockers' and jsonb_array_length(proof_t.j(v) -> 'blockers') = 7 and (select status from public.scorecard where id = sid) = 'draft', v);

  v := proof_t.try(t, format('select public.scorecard_save(%L,%L::jsonb,%L)::text', sid, ans, 'go-live dry run (rolled back)'));
  perform proof_t.put('2 save', 'scorecard_save answer', proof_t.j(v));
  perform proof_t.ok('2: save keeps 7 answers with no warnings', (proof_t.j(v) ->> 'saved')::int = 7 and jsonb_array_length(proof_t.j(v) -> 'warnings') = 0, v);
  perform proof_t.put('2 save', 'scorecard row after save (draft)', (select to_jsonb(s) from public.scorecard s where s.id = sid));
  v := proof_t.try(t, format('select public.scorecard_get(%L)::text', sid));
  perform proof_t.ok('2: reading the draft back shows the saved answers and the notes', jsonb_array_length(proof_t.j(v) -> 'answers') = 7 and proof_t.j(v) -> 'scorecard' ->> 'notes' = 'go-live dry run (rolled back)', v);

  v := proof_t.try(t, format('select public.scorecard_submit(%L)::text', sid));
  j := proof_t.j(v);
  perform proof_t.put('3 submit', 'scorecard_submit answer', j);
  select * into sc from public.scorecard where id = sid;
  perform proof_t.put('3 submit', 'scorecard row after submit (every column)', to_jsonb(sc));
  perform proof_t.put('3 submit', 'scorecard_answer rows after submit', (select jsonb_agg(to_jsonb(a) order by a.item_code) from public.scorecard_answer a where a.scorecard_id = sid));
  perform proof_t.ok('3: a complete scorecard submits (status submitted, submitted_at set, basis monday, items counted, scores filled in)',
    (j ->> 'ok')::boolean and sc.status = 'submitted' and sc.submitted_at is not null and sc.basis = 'monday' and sc.counted_items >= 1
    and sc.computed_score is not null and sc.overseer_score is not null, v);
  v := proof_t.try(t, format('select public.scorecard_submit(%L)::text', sid));
  perform proof_t.ok('3: a second submit changes nothing (already_submitted)', (proof_t.j(v) ->> 'already_submitted')::boolean, v);
  v := proof_t.try(t, format('select public.scorecard_save(%L,''[{"item_code":"RES-1","rating":2}]''::jsonb)::text', sid));
  perform proof_t.ok('3: save after submit is refused and the rating is unchanged',
    proof_t.j(v) ->> 'code' = 'already_submitted' and (select rating from public.scorecard_answer where scorecard_id = sid and item_code = 'RES-1') = 9, v);
  v := proof_t.try(t, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', home5, wk, k2));
  perform proof_t.ok('3: a second resident scorecard for the same home and week is refused (already_exists)', proof_t.j(v) ->> 'code' = 'already_exists', v);

  -- a facility-kind DRAFT, left unfinished: used to show what leadership sees of a draft
  v := proof_t.try(t, format('select public.scorecard_start(%L,''facility'',%L,%L)::text', home5, wk, k3));
  sid_fac := (proof_t.j(v) -> 'scorecard' ->> 'id')::uuid;
  perform proof_t.ok('3: the facility scorecard starts as a draft too', proof_t.j(v) -> 'scorecard' ->> 'status' = 'draft', v);

  -- (2) leadership reads
  foreach lr in array lead_roles loop
    lu := proof_t.c('lead_' || lr)::uuid;
    if lu is null then perform proof_t.ok('2: a login with role ' || lr || ' exists', false, 'none found'); continue; end if;
    v := proof_t.try(lu, format('select public.scorecard_get(%L)::text', sid));
    perform proof_t.ok('2: ' || lr || ' reads the submitted scorecard (get): status submitted and 7 answers',
      proof_t.j(v) -> 'scorecard' ->> 'status' = 'submitted' and jsonb_array_length(proof_t.j(v) -> 'answers') = 7, v);
    if lr = 'executive_director' then
      perform proof_t.put('4 leadership read', 'scorecard_get as executive_director (scorecard, scores, and each answer in short form)',
        jsonb_build_object('scorecard', proof_t.j(v) -> 'scorecard', 'scores', proof_t.j(v) -> 'scores',
          'answers', (select jsonb_agg(jsonb_build_object('item', a ->> 'item_code', 'status', a ->> 'status', 'rating', a ->> 'rating', 'computed', a ->> 'computed_status', 'points', a ->> 'computed_points') order by a ->> 'item_code')
                        from jsonb_array_elements(proof_t.j(v) -> 'answers') a)));
    end if;
    v := proof_t.try(lu, format('select public.scorecard_list_for_home(%L,%L)::text', home5, wk));
    perform proof_t.ok('2: ' || lr || ' lists home 5 for the week and sees the submitted resident scorecard and the facility draft',
      exists (select 1 from jsonb_array_elements(proof_t.j(v) -> 'scorecards') e where (e ->> 'id')::uuid = sid and e ->> 'status' = 'submitted')
      and exists (select 1 from jsonb_array_elements(proof_t.j(v) -> 'scorecards') e where (e ->> 'id')::uuid = sid_fac and e ->> 'status' = 'draft'), v);
    if lr = 'executive_director' then perform proof_t.put('4 leadership read', 'scorecard_list_for_home(home 5, week) as executive_director', proof_t.j(v)); end if;
    v := proof_t.try(lu, format('select public.scorecard_week_overview(%L)::text', wk));
    j := proof_t.j(v);
    perform proof_t.ok('2: ' || lr || ' week overview shows home 5 with the resident scorecard submitted',
      exists (select 1 from jsonb_array_elements(j -> 'homes') h where (h ->> 'facility_id')::uuid = home5 and (h -> 'kinds' -> 'resident' ->> 'id')::uuid = sid and h -> 'kinds' -> 'resident' ->> 'status' = 'submitted'), v);
    if lr = 'executive_director' then
      perform proof_t.put('4 leadership read', 'scorecard_week_overview: the home-5 entry (all other homes omitted here)',
        (select h from jsonb_array_elements(j -> 'homes') h where (h ->> 'facility_id')::uuid = home5));
      perform proof_t.put('4 leadership read', 'scorecard_week_overview: how many homes it lists, and how many have any scorecard',
        jsonb_build_object('homes', jsonb_array_length(j -> 'homes'), 'homes_with_a_scorecard', (select count(*) from jsonb_array_elements(j -> 'homes') h where h -> 'kinds' <> '{}'::jsonb)));
    end if;
    -- leadership never writes
    perform proof_t.ok('2: ' || lr || ' cannot save, submit or start (all refused 42501)',
      proof_t.try(lu, format('select public.scorecard_save(%L,''[]''::jsonb)::text', sid_fac)) = 'err:42501'
      and proof_t.try(lu, format('select public.scorecard_submit(%L)::text', sid_fac)) = 'err:42501'
      and proof_t.try(lu, format('select public.scorecard_start(%L,''staff'',%L,%L)::text', home5, wk, gen_random_uuid())) = 'err:42501');
  end loop;
  perform proof_t.put('4 leadership read', 'NOTE: a leadership login also sees an UNFINISHED draft (list shows status draft); the screen shows what the server returns',
    (select jsonb_agg(jsonb_build_object('kind', e ->> 'kind', 'status', e ->> 'status') order by e ->> 'kind')
       from jsonb_array_elements(proof_t.j(proof_t.try(proof_t.c('lead_executive_director')::uuid, format('select public.scorecard_list_for_home(%L,%L)::text', home5, wk))) -> 'scorecards') e));

  -- (3) scope: another overseer's home
  v := proof_t.try(d, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', home4, wk, k4));
  j := proof_t.j(v); sid_d := (j -> 'scorecard' ->> 'id')::uuid;
  perform proof_t.put('5 scope', 'a REAL overseer (home 4) starts a resident scorecard on her REAL submitted walkthrough: prefill rows with a computed answer',
    jsonb_build_object('ok', j -> 'ok', 'no_walkthrough', j -> 'no_walkthrough', 'items_prefilled', jsonb_array_length(j -> 'prefill'),
      'items_with_a_computed_answer', (select count(*) from jsonb_array_elements(j -> 'prefill') e where e ->> 'computed_status' is not null),
      'computed', (select jsonb_agg(jsonb_build_object('item', e ->> 'item_code', 'status', e ->> 'computed_status', 'points', e ->> 'computed_points') order by e ->> 'item_code') from jsonb_array_elements(j -> 'prefill') e)));
  perform proof_t.ok('5: the home-4 overseer starts on her own home and the real walkthrough is found (no_walkthrough false)', (j ->> 'ok')::boolean and (j ->> 'no_walkthrough')::boolean is false, v);

  v := proof_t.try(t, format('select public.scorecard_start(%L,''staff'',%L,%L)::text', home4, wk, gen_random_uuid()));
  perform proof_t.ok('5: the test login (home 5 only) cannot START on home 4', v = 'err:42501', v);
  v := proof_t.try(t, format('select public.scorecard_list_for_home(%L,%L)::text', home4, wk));
  perform proof_t.ok('5: the test login cannot LIST home 4', v = 'err:42501', v);
  v := proof_t.try(t, format('select public.scorecard_get(%L)::text', sid_d));
  perform proof_t.ok('5: the test login cannot READ the home-4 scorecard', v = 'err:42501', v);
  perform proof_t.ok('5: the test login cannot SAVE or SUBMIT the home-4 scorecard',
    proof_t.try(t, format('select public.scorecard_save(%L,''[]''::jsonb)::text', sid_d)) = 'err:42501'
    and proof_t.try(t, format('select public.scorecard_submit(%L)::text', sid_d)) = 'err:42501');
  perform proof_t.ok('5: the home-4 overseer cannot read or start on home 5',
    proof_t.try(d, format('select public.scorecard_get(%L)::text', sid)) = 'err:42501'
    and proof_t.try(d, format('select public.scorecard_start(%L,''staff'',%L,%L)::text', home5, wk, gen_random_uuid())) = 'err:42501'
    and proof_t.try(d, format('select public.scorecard_list_for_home(%L,%L)::text', home5, wk)) = 'err:42501');
  perform proof_t.ok('5: a third overseer (neither home) cannot read either scorecard',
    proof_t.try(l, format('select public.scorecard_get(%L)::text', sid)) = 'err:42501'
    and proof_t.try(l, format('select public.scorecard_get(%L)::text', sid_d)) = 'err:42501');

  -- an overseer who is given home 5 (inside this batch only) can read it and still cannot write it
  insert into public.user_facility_access (user_id, facility_id) values (l, home5);
  perform proof_t.put('5 scope', 'shared home: a second overseer was given home 5 INSIDE this batch (user_facility_access row, rolled back)',
    (select to_jsonb(u) - 'user_email' from public.user_facility_access u where u.user_id = l and u.facility_id = home5));
  perform proof_t.ok('5: the overseer who shares home 5 can READ its submitted scorecard and its draft, and LIST the home',
    proof_t.try(l, format('select public.scorecard_get(%L)::text', sid)) like 'ok:%'
    and proof_t.try(l, format('select public.scorecard_get(%L)::text', sid_fac)) like 'ok:%'
    and proof_t.try(l, format('select public.scorecard_list_for_home(%L,%L)::text', home5, wk)) like 'ok:%');
  perform proof_t.ok('5: ...but cannot SAVE or SUBMIT the other overseer''s scorecard (only its owner writes)',
    proof_t.try(l, format('select public.scorecard_save(%L,''[]''::jsonb)::text', sid_fac)) = 'err:42501'
    and proof_t.try(l, format('select public.scorecard_submit(%L)::text', sid_fac)) = 'err:42501');
  v := proof_t.try(l, format('select public.scorecard_start(%L,''facility'',%L,%L)::text', home5, wk, gen_random_uuid()));
  perform proof_t.put('5 scope', 'shared home: the second overseer starting the SAME home/kind/week gets already_exists and NO scorecard body (what the screen can show her)', proof_t.j(v));
  perform proof_t.ok('5: ...and starting the same home, kind and week is refused (already_exists, no scorecard handed over)',
    proof_t.j(v) ->> 'code' = 'already_exists' and jsonb_typeof(proof_t.j(v) -> 'scorecard') = 'null', v);
  delete from public.user_facility_access where user_id = l and facility_id = home5;

  -- side effects of the whole scorecard flow
  cnt_before := proof_t.c('counts_before')::jsonb; cnt_after := proof_t.counts();
  perform proof_t.put('6 side effects', 'row counts before the flow and after it', jsonb_build_object('before', cnt_before, 'after', cnt_after));
  perform proof_t.ok('6: the flow created no task, no alert, no thread and no message',
    cnt_before -> 'task' = cnt_after -> 'task' and cnt_before -> 'system_alert' = cnt_after -> 'system_alert'
    and cnt_before -> 'communication_thread' = cnt_after -> 'communication_thread' and cnt_before -> 'communication_message' = cnt_after -> 'communication_message', cnt_before::text || ' vs ' || cnt_after::text);
  perform proof_t.ok('6: only the three scorecards this batch made exist (resident home 5, facility home 5, resident home 4)',
    (select count(*) from public.scorecard) = 3 and (select count(*) from public.scorecard where status = 'submitted') = 1);
end $run$;

-- ------------------------------------------------------------------------------------------------------------------ the duty engine, dry run only
create table proof_t.eng as
select d::date as day, e.o_action, e.o_duty, e.o_level, e.o_week, e.o_due, e.o_level_date, e.o_overseer, e.o_home, e.o_recipient
  from generate_series(date '2026-12-14', date '2026-12-22', interval '1 day') d
  cross join lateral public.overseer_duty_engine(true, d::date) e;

do $eng$
declare
  expected text[] := array['18,21,22,4', '12,13,17,9', '14,19,31', '16,28,29'];  -- the four overseers' homes, each list sorted as text
  exp_all text[] := array['4','18','21','22','9','12','13','17','14','19','31','16','28','29'];
  got_all text[]; no_overseer text[]; ov record; ok_sets boolean := true; set_txt text; e_sets jsonb := '[]'::jsonb; arr text[]; matched text[] := '{}';
begin
  perform proof_t.put('7 engine 2026-12-14', 'EVERY row the dry run returns for Monday 2026-12-14 (walkthrough, mar_check, scorecard, plus notes)',
    (select jsonb_agg(jsonb_build_object('action', o_action, 'duty', o_duty, 'level', o_level, 'week', o_week, 'due', o_due, 'level_date', o_level_date,
        'overseer', o_overseer, 'home', o_home, 'recipient', o_recipient)
        order by o_duty nulls first, o_level, o_overseer, case when o_home ~ '^\d+$' then o_home::int end)
       from proof_t.eng where day = date '2026-12-14'));
  perform proof_t.put('7 engine later days', 'per day, duty, level: rows, distinct overseers, recipient (assumes nothing new is submitted; the homes per overseer are listed under who-has-which-homes)',
    (select jsonb_agg(x order by x ->> 'day', x ->> 'duty', x ->> 'level') from (
       select jsonb_build_object('day', day, 'duty', o_duty, 'level', o_level, 'week', o_week, 'due', o_due, 'level_date', o_level_date,
              'recipient', case when o_level = 'reminder' then 'the overseer herself' else min(o_recipient) end,
              'rows', count(*), 'overseers', count(distinct o_overseer)) x
         from proof_t.eng where o_action = 'would create'
        group by day, o_duty, o_level, o_week, o_due, o_level_date) z));
  perform proof_t.put('7 engine notes', 'rows that are not "would create" (switch note, verify skipped, warnings), distinct',
    (select jsonb_agg(distinct o_action || coalesce(' [' || o_duty || ']', '')) from proof_t.eng where o_action <> 'would create'));

  select array_agg(distinct o_home) into got_all from proof_t.eng where o_action = 'would create';
  perform proof_t.ok('7: the engine would act on exactly the 14 homes of the four overseers',
    got_all is not null and (select array_agg(x order by x) from unnest(got_all) x) = (select array_agg(x order by x) from unnest(exp_all) x), coalesce(array_to_string(got_all, ','), 'none'));
  perform proof_t.ok('7: never home 5', not exists (select 1 from proof_t.eng where o_home = '5'));
  perform proof_t.ok('7: exactly 4 distinct overseers are named', (select count(distinct o_overseer) from proof_t.eng where o_action = 'would create') = 4,
    (select count(distinct o_overseer)::text from proof_t.eng where o_action = 'would create'));
  for ov in select distinct o_overseer from proof_t.eng where o_action = 'would create' loop
    select array_agg(distinct o_home order by o_home) into arr from proof_t.eng where o_action = 'would create' and o_overseer = ov.o_overseer;
    set_txt := array_to_string(arr, ',');
    ok_sets := ok_sets and set_txt = any (expected);
    matched := matched || set_txt;
    e_sets := e_sets || jsonb_build_array(jsonb_build_object('overseer', ov.o_overseer, 'homes', arr));
  end loop;
  perform proof_t.put('7 engine who-has-which-homes', 'each overseer the engine names, with the homes it names for her', e_sets);
  perform proof_t.ok('7: each overseer is named for exactly her own set of homes (4/18/21/22, 9/12/13/17, 14/19/31, 16/28/29), all four sets covered',
    ok_sets and (select count(distinct m) from unnest(matched) m) = 4, array_to_string(matched, ' | '));
  select array_agg(f.home_number order by case when f.home_number ~ '^\d+$' then f.home_number::int end) into no_overseer
    from public.facility f where f.facility_type = 'main' and f.status = 'active' and nullif(btrim(f.home_number), '') is not null
     and not exists (select 1 from public.user_facility_access u join public.user_profile up on (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
                       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
                      where u.facility_id = f.id and coalesce(up.is_active, false));
  perform proof_t.put('7 engine homes with no active overseer', 'active main homes with a number and no ACTIVE overseer (the engine must name none of these)', to_jsonb(no_overseer));
  perform proof_t.ok('7: no home without an active overseer is named', not exists (select 1 from proof_t.eng e where e.o_home = any (no_overseer)), array_to_string(no_overseer, ','));
  perform proof_t.ok('7: scorecard rows exist only from the Friday of the week of 2026-12-14 (2026-12-18); none for the missed week of 2026-12-07',
    not exists (select 1 from proof_t.eng where o_duty = 'scorecard' and o_week = date '2026-12-07')
    and exists (select 1 from proof_t.eng where o_duty = 'scorecard' and o_week = date '2026-12-14' and o_level = 'reminder' and o_level_date = date '2026-12-18'));
  perform proof_t.ok('7: nothing is created for the week of 2026-12-07 for walkthrough, MAR check or scorecard (the missed week is not chased)',
    not exists (select 1 from proof_t.eng where o_action = 'would create' and o_week = date '2026-12-07'));
  perform proof_t.ok('7: the dry run says duty_alerts_enabled is OFF', exists (select 1 from proof_t.eng where o_action like 'note: duty_alerts_enabled is OFF%'));

  -- who sees the in-app alerts, and whether anything emails them
  perform proof_t.put('8 recipients', 'who would SEE the alerts in the Alert Center (first name + last initial)',
    jsonb_build_object(
      'reminder (to the overseer herself)', (select jsonb_agg(distinct o_overseer) from proof_t.eng where o_action = 'would create' and o_level = 'reminder'),
      'day1 role (compliance_manager = Team Lead), every active holder', (select jsonb_agg(up.first_name || ' ' || left(coalesce(up.last_name, ''), 1) || '.' order by up.first_name)
          from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where fa.assigned_role = 'compliance_manager' and coalesce(up.is_active, false)),
      'day2 role (home_director), every active holder', (select jsonb_agg(up.first_name || ' ' || left(coalesce(up.last_name, ''), 1) || '.' order by up.first_name)
          from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where fa.assigned_role = 'home_director' and coalesce(up.is_active, false))));
  perform proof_t.put('8 email paths', 'facts read from the live database about email (see the PR for what was NOT read: the deployed edge functions)',
    jsonb_build_object(
      'email_test_mode', (select value from public.overseer_rule where key = 'email_test_mode'),
      'public functions whose source mentions email_test_mode', (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and prosrc ilike '%email_test_mode%'),
      'promote_alerts_to_tasks default allow-list', (select pg_get_function_arguments(oid) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'promote_alerts_to_tasks'),
      'cron jobs that call promote_alerts_to_tasks', (select jsonb_agg(jobid || ' ' || jobname || ' active=' || active || ' ' || command) from cron.job where command ilike '%promote_alerts_to_tasks%'),
      'non-internal triggers on system_alert', (select count(*) from pg_trigger where tgrelid = 'public.system_alert'::regclass and not tgisinternal)));
  perform proof_t.ok('8: no engine alert type is on promote_alerts_to_tasks''s default list (so cron 37 never turns them into tasks)',
    (select pg_get_function_arguments(oid) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'promote_alerts_to_tasks') not like '%overseer_duty%');
  perform proof_t.ok('8: nothing in the public schema reads email_test_mode, and system_alert has no trigger',
    (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and prosrc ilike '%email_test_mode%') = 0
    and (select count(*) from pg_trigger where tgrelid = 'public.system_alert'::regclass and not tgisinternal) = 0);
  perform proof_t.ok('8: the three switches are exactly as they were (page_open.scorecard "false", duty_alerts_enabled false, cron 79 inactive, email_test_mode true)',
    (select value from public.overseer_rule where key = 'page_open.scorecard') = '"false"'::jsonb
    and (select value from public.overseer_rule where key = 'duty_alerts_enabled') = 'false'::jsonb
    and (select value from public.overseer_rule where key = 'email_test_mode') = 'true'::jsonb
    and (select active from cron.job where jobid = 79) is false);
end $eng$;

-- ------------------------------------------------------------------------------------------------------------------ report (always raises, so everything above rolls back)
do $rep$
declare v text;
begin
  select 'PASS=' || count(*) filter (where status = 'PASS') || ' FAIL=' || count(*) filter (where status = 'FAIL') || E'\n' ||
         coalesce(string_agg(label || ' :: ' || coalesce(detail, ''), E'\n' order by n) filter (where status = 'FAIL'), 'no failures') || E'\n' ||
         '--- CHECKS ---' || E'\n' || string_agg(status || '  ' || label, E'\n' order by n) into v from proof_t.r;
  raise exception E'SCORECARD GO-LIVE DRY RUN (rolled back)\n%\n--- ROWS ---\n%', v,
    (select string_agg(section || ' | ' || label || E'\n' || coalesce(data::text, 'null'), E'\n' order by n) from proof_t.out);
end $rep$;
