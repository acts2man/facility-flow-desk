-- LIVE ROUTING TEST, ROLLED BACK ON PURPOSE. One DO block that ALWAYS ends in RAISE EXCEPTION, so nothing persists.
-- Run only after Troy types "watching". Three separate calls: (1) 03a_counts.sql, (2) this file, (3) 03a_counts.sql again.
--
-- What it does (acts as the pilot overseer through the real `authenticated` role; changes nothing outside this transaction):
--   preconditions (STOP, create nothing, if any fails)  ->  W2: four maintenance answers A refer / B self / C no route / D refer+urgent
--   ->  first Submit must be REFUSED (abort the whole test unless refused with nothing created)  ->  C gets "refer", Submit again
--   ->  print routing per item  ->  W3: one refer answer, Pio set inactive INSIDE the block (as the owner role), Submit, who gets it.
-- WHICH DATES (no date is hard-coded, and today-7 is NOT used): at run time the block reads current_date and the Los Angeles date, lists
--   every ISO week that walkthrough_start accepts (a date from today-14 through today), and keeps only the weeks in which she has NO
--   non-cancelled walkthrough at home #5 (walkthrough_start would hand back that walkthrough instead of making a new one, and
--   walkthrough_one_per_home_week allows one per home and week). It takes two DIFFERENT free weeks: the first for items A to D (W2), the
--   second for the Pio-inactive case (W3), weeks before this one first, this week only if fewer than two earlier weeks are free. Inside a
--   week it uses the latest allowed date. Fewer than two free weeks = ABORT before anything is created, with every date examined printed.
-- It never touches an existing walkthrough of hers (ids + md5 of every row are compared before and after; her real draft a486b86d is
--   shown and checked by name) and every row it makes is rolled back.
-- The block calls no other function than the live ones the app calls (walkthrough_start / stamp / save_answers / submit). No pg_temp helper.
-- Every result line is PASS / FAIL / INFO / ROW; the whole report comes back as the text of the final exception.

do $t$
declare
  c_over  constant uuid := '9951dc70-566d-4dca-af54-24f110540de3';
  c_email constant text := 'acts238tn@aol.com';
  res text[] := '{}';
  orig_claims text := current_setting('request.jwt.claims', true);
  names jsonb; v_today date; v_la date; d2 date; d3 date; wk2 date; wk3 date; v_this_wk date;
  v_free jsonb := '[]'::jsonb; v_exam text := ''; n_free int; v_draft record;
  v_fac uuid; v_pio uuid; v_pio_active boolean; n int; v_txt text;
  i_a uuid; i_b uuid; i_c uuid; i_d uuid;
  mk_a text; mk_b text; mk_c text; mk_d text; mk_e text; tag text := substr(md5(random()::text || clock_timestamp()::text), 1, 8);
  r jsonb; w2 uuid; w3 uuid; wrow record; x record; y record; ans record; tk record;
  pre_ids uuid[]; fp_w_before text; fp_a_before text; fp_w_after text; fp_a_after text;
  alert_before uuid[]; outbox_before uuid[];
  c_task0 int; c_event0 int; c_alert0 int; c_wt0 int; c_ans0 int; c_rep0 int; c_lock0 int; c_out0 int;
  n_alert_global0 int; n_alert_urgent0 int; n_alert_w2 int; n_alert_global1 int; n_alert_urgent1 int;
  own_w2 uuid; own_w3_before uuid; own_w3_after uuid; fallback_ed uuid;
  exp_rec uuid[]; act_rec uuid[]; exp_mem text[]; act_mem text[]; exp_mem_n int;
  ok boolean; v_abort boolean := false; v_w3_skip boolean := false; v_head text;
  v_state text; v_msg text; v_ctx text; v_ok2 boolean; n_pass int; n_fail int; out text;
begin
  begin  -- ===== MAIN (any failure inside lands in the handler at the bottom; the report is still printed) =====
    res := res || format('INFO|OWNER PHASE as seen: current_user=%s session_user=%s auth.uid()=%s request.jwt.claims=%s',
                         current_user, session_user, coalesce(auth.uid()::text, 'NULL'), coalesce(orig_claims, 'NULL'));
    select jsonb_object_agg(id::text, btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) || ' [' || left(id::text, 8) || ']')
      into names from public.user_profile;
    v_today := public.overseer__today(); v_la := (now() at time zone 'America/Los_Angeles')::date; v_this_wk := public.overseer__week_start(v_today);
    res := res || format('INFO|dates read at run time: current_date=%s (session TimeZone %s) | Los Angeles date=%s | overseer__today()=%s (the date walkthrough_start uses) | walkthrough_start accepts %s (today-14) through %s (today) | this week starts %s',
                         current_date, current_setting('TimeZone'), v_la, v_today, v_today - 14, v_today, v_this_wk);
    if v_today is distinct from v_la then
      raise exception 'ABORT precondition: overseer__today() (%) is not the Los Angeles date (%). Nothing created.', v_today, v_la; end if;

    -- ===== PRECONDITIONS (all read-only; nothing created yet) =====
    if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_answer' and column_name = 'maintenance_route') then
      raise exception 'ABORT precondition 1: walkthrough_answer.maintenance_route does not exist on this database. Nothing created.'; end if;
    res := res || 'PASS|precondition 1: walkthrough_answer.maintenance_route column exists'::text;
    select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'walkthrough_submit' and pg_get_functiondef(p.oid) like '%v_miss_n > 0%';
    res := res || format('INFO|live walkthrough_submit carries the maintenance refusal clause (v_miss_n > 0): %s', case when n = 1 then 'yes' else 'NO (' || n || ')' end);
    res := res || format('INFO|live function md5: save_answers=%s get=%s submit=%s',
      (select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'walkthrough_save_answers'),
      (select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'walkthrough_get'),
      (select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'walkthrough_submit'));

    if not exists (select 1 from public.user_profile where id = c_over and lower(email) = c_email and coalesce(is_active, false)) then
      raise exception 'ABORT precondition 2: % (%) is not an ACTIVE login with that email. Nothing created.', c_email, c_over; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true);   -- claims only, still the owner role
    if not public.overseer__is_overseer() then
      raise exception 'ABORT precondition 2: overseer__is_overseer() is false for her (her role rows: %). Nothing created.',
        (select string_agg(fa.assigned_role, ',' order by fa.created_at) from public.functional_assignment fa where lower(fa.user_email) = c_email); end if;
    select count(*) into n from public.facility f where f.home_number::text = '5' and f.facility_type = 'main' and f.status = 'active';
    if n <> 1 then raise exception 'ABORT precondition 2: expected exactly one active main home numbered 5, found %. Nothing created.', n; end if;
    select f.id into v_fac from public.facility f where f.home_number::text = '5' and f.facility_type = 'main' and f.status = 'active';
    if not public.overseer__home_ok(v_fac) then
      raise exception 'ABORT precondition 2: home 5 (%) is not one of her assigned homes. Nothing created.', v_fac; end if;
    perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
    res := res || format('PASS|precondition 2: %s is an active home_overseer (her role rows: %s) and home #5 (%s) is one of her homes',
      c_email, (select string_agg(fa.assigned_role, ',' order by fa.created_at) from public.functional_assignment fa where lower(fa.user_email) = c_email), (select name from public.facility where id = v_fac));

    select count(*) into n from public.user_profile where id::text like '00e331ef%';
    if n <> 1 then raise exception 'ABORT precondition 3: % users match id prefix 00e331ef (need exactly 1). Nothing created.', n; end if;
    select id, coalesce(is_active, false) into v_pio, v_pio_active from public.user_profile where id::text like '00e331ef%';
    if not v_pio_active then raise exception 'ABORT precondition 3: Pio (%) is already inactive, so W3 would test nothing. Nothing created.', v_pio; end if;
    res := res || format('PASS|precondition 3: exactly one user matches 00e331ef: %s (active)', names->>v_pio::text);

    if not public.overseer__portal_open() then
      raise exception 'ABORT precondition 4: the portal is not open (portal_opens_on = %). Nothing created.', public.overseer__setting('portal_opens_on'); end if;
    res := res || format('PASS|precondition 4: portal is open (portal_opens_on=%s)', public.overseer__setting('portal_opens_on'));

    -- precondition 5: list the weeks walkthrough_start allows, keep the ones where she has no non-cancelled walkthrough at home 5 (read-only).
    -- The "taken" test is the same predicate walkthrough_start and the unique index walkthrough_one_per_home_week use.
    for x in
      select k.wk, min(k.d) as first_ok, max(k.d) as last_ok,
             (select count(*) from public.walkthrough t where t.overseer_id = c_over and t.facility_id = v_fac and t.week_start = k.wk and t.status <> 'cancelled') as taken,
             (select string_agg(format('%s dated %s status %s', t.id, t.walkthrough_date, t.status), '; ' order by t.walkthrough_date)
                from public.walkthrough t where t.overseer_id = c_over and t.facility_id = v_fac and t.week_start = k.wk and t.status <> 'cancelled') as what
        from (select v_today - 14 + g as d, public.overseer__week_start(v_today - 14 + g) as wk from generate_series(0, 14) g) k
       group by k.wk order by k.wk
    loop
      res := res || format('ROW|precondition 5 week examined|week of %s: walkthrough_start accepts %s to %s | her non-cancelled walkthroughs at home 5 that week: %s%s | %s',
                           x.wk, x.first_ok, x.last_ok, x.taken, case when x.taken > 0 then ' (' || x.what || ')' else '' end,
                           case when x.taken = 0 then 'FREE' else 'TAKEN' end);
      v_exam := v_exam || format('[week of %s, dates %s to %s: %s] ', x.wk, x.first_ok, x.last_ok, case when x.taken = 0 then 'free' else 'TAKEN by ' || x.what end);
      if x.taken = 0 then v_free := v_free || jsonb_build_array(jsonb_build_object('wk', x.wk, 'd', x.last_ok)); end if;
    end loop;
    n_free := jsonb_array_length(v_free);
    if n_free < 2 then
      raise exception 'ABORT precondition 5: only % week(s) are free for her at home 5; the test needs two different ones. Today (LA) = %, walkthrough_start accepts % to %. Dates examined: %. Nothing created, nothing touched.',
        n_free, v_today, v_today - 14, v_today, v_exam; end if;
    select (e->>'wk')::date, (e->>'d')::date into wk2, d2 from jsonb_array_elements(v_free) e order by ((e->>'wk')::date = v_this_wk), (e->>'wk')::date desc limit 1;
    select (e->>'wk')::date, (e->>'d')::date into wk3, d3 from jsonb_array_elements(v_free) e order by ((e->>'wk')::date = v_this_wk), (e->>'wk')::date desc offset 1 limit 1;
    if wk2 is null or wk3 is null or wk2 = wk3 or d2 is null or d3 is null
       or d2 not between v_today - 14 and v_today or d3 not between v_today - 14 and v_today
       or public.overseer__week_start(d2) <> wk2 or public.overseer__week_start(d3) <> wk3 then
      raise exception 'ABORT precondition 5: could not pick two different usable weeks (W2 % / %, W3 % / %). Nothing created.', wk2, d2, wk3, d3; end if;
    res := res || format('PASS|precondition 5: %s weeks are free for her at home 5; W2 (items A to D) = %s in the week of %s, W3 (Pio inactive) = %s in the week of %s; different weeks, both inside today-14..today; today-7 not used',
                         n_free, d2, wk2, d3, wk3);
    for v_draft in select w.id, w.walkthrough_date, w.week_start, w.status, w.facility_id from public.walkthrough w where w.overseer_id = c_over and w.id::text like 'a486b86d%' loop
      res := res || format('%s|her real draft a486b86d (%s): dated %s, week of %s, status %s, %s; it is outside both test weeks and is not touched',
                           case when (v_draft.facility_id is distinct from v_fac) or v_draft.week_start not in (wk2, wk3) then 'PASS' else 'FAIL' end,
                           v_draft.id, v_draft.walkthrough_date, v_draft.week_start, v_draft.status, case when v_draft.facility_id = v_fac then 'at home 5' else 'NOT at home 5' end);
    end loop;
    if not found then res := res || 'INFO|no walkthrough of hers has an id starting a486b86d on this database (the check above had nothing to show)'::text; end if;

    select id into i_a from public.walkthrough_item where code = 'P34' and active and category = 'maintenance' and photo_requirement <> 'required' and not force_urgent;
    select id into i_b from public.walkthrough_item where code = 'P22' and active and category = 'maintenance' and photo_requirement <> 'required' and not force_urgent;
    select id into i_c from public.walkthrough_item where code = 'P14' and active and category = 'maintenance' and photo_requirement <> 'required' and not force_urgent;
    select id into i_d from public.walkthrough_item where code = 'P40' and active and category = 'maintenance' and photo_requirement <> 'required';
    if i_a is null or i_b is null or i_c is null or i_d is null then
      raise exception 'ABORT precondition 6: the test items are not all active maintenance items with an optional photo (P34 %, P22 %, P14 %, P40 %). Nothing created.', i_a, i_b, i_c, i_d; end if;
    res := res || 'PASS|precondition 6: items A=P34 B=P22 C=P14 D=P40 are active maintenance items, photo optional (A, B, C not force-urgent)'::text;

    -- ===== SNAPSHOT BEFORE =====
    select coalesce(array_agg(id), '{}') into pre_ids from public.walkthrough where overseer_id = c_over;
    select coalesce(md5(string_agg(md5(to_jsonb(w)::text), ',' order by w.id)), '-') into fp_w_before from public.walkthrough w where w.overseer_id = c_over;
    select coalesce(md5(string_agg(md5(to_jsonb(a)::text), ',' order by a.id)), '-') into fp_a_before from public.walkthrough_answer a join public.walkthrough w on w.id = a.walkthrough_id where w.overseer_id = c_over;
    select coalesce(array_agg(id), '{}') into alert_before from public.system_alert;
    select coalesce(array_agg(id), '{}') into outbox_before from public.overseer_urgent_outbox;
    select count(*) into c_task0 from public.task;                      select count(*) into c_event0 from public.task_event;
    select count(*) into c_alert0 from public.system_alert;             select count(*) into c_wt0 from public.walkthrough;
    select count(*) into c_ans0 from public.walkthrough_answer;         select count(*) into c_rep0 from public.overseer_repair_state;
    select count(*) into c_lock0 from public.auth_lock_request;         select count(*) into c_out0 from public.overseer_urgent_outbox;
    res := res || format('INFO|snapshot before: task=%s task_event=%s system_alert=%s walkthrough=%s answer=%s repair_state=%s auth_lock_request=%s outbox=%s; her existing walkthroughs: %s (ids %s)',
      c_task0, c_event0, c_alert0, c_wt0, c_ans0, c_rep0, c_lock0, c_out0, cardinality(pre_ids), coalesce(array_to_string(pre_ids, ','), 'none'));
    for x in select m.user_id, m.is_primary, m.active, coalesce(up.is_active, false) ua from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id order by m.is_primary desc, m.active desc loop
      res := res || format('ROW|maintenance group before|%s primary=%s member_active=%s login_active=%s', names->>x.user_id::text, x.is_primary, x.active, x.ua);
    end loop;
    own_w2 := public.overseer__repair_owner();
    select up.id into fallback_ed from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
      where fa.assigned_role = 'executive_director' and coalesce(up.is_active, false) order by up.created_at limit 1;
    res := res || format('INFO|overseer__repair_owner() BEFORE anything = %s (Pio is the owner: %s); fallback if no active Primary = oldest active executive director = %s',
      coalesce(names->>own_w2::text, 'NOBODY'), coalesce(own_w2 = v_pio, false), coalesce(names->>fallback_ed::text, 'NOBODY'));

    mk_a := 'ZZRT-' || tag || '-A'; mk_b := 'ZZRT-' || tag || '-B'; mk_c := 'ZZRT-' || tag || '-C'; mk_d := 'ZZRT-' || tag || '-D'; mk_e := 'ZZRT-' || tag || '-E';

    -- ===== W2 =====
    perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true);
    set local role authenticated;
    res := res || format('INFO|IMPERSONATING as seen: current_user=%s auth.uid()=%s (expected %s)', current_user, coalesce(auth.uid()::text, 'NULL'), c_over);
    r := public.walkthrough_start(v_fac, d2, gen_random_uuid());
    reset role; perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
    w2 := (r->'walkthrough'->>'id')::uuid;
    if w2 is null or w2 = any (pre_ids) or not exists (select 1 from public.walkthrough where id = w2 and status = 'draft' and walkthrough_date = d2 and week_start = wk2 and overseer_id = c_over) then
      raise exception 'ABORT W2: walkthrough_start did not create a fresh draft (returned %: %). Stopping before touching it.', w2, r; end if;
    res := res || format('PASS|W2 is a NEW draft (%s) dated %s, week %s, not one of her %s existing walkthroughs', w2, d2, wk2, cardinality(pre_ids));

    perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true); set local role authenticated;
    r := public.walkthrough_stamp_arrival(w2, w2 || '/' || gen_random_uuid() || '.jpg');   if not (r->>'ok')::boolean then raise exception 'ABORT W2 arrival: %', r; end if;
    r := public.walkthrough_stamp_departure(w2, w2 || '/' || gen_random_uuid() || '.jpg'); if not (r->>'ok')::boolean then raise exception 'ABORT W2 departure: %', r; end if;
    r := public.walkthrough_save_answers(w2, jsonb_build_array(
      jsonb_build_object('item_id', i_a, 'status', 'needs_attention', 'maintenance_route', 'refer', 'note', mk_a),
      jsonb_build_object('item_id', i_b, 'status', 'not_met',         'maintenance_route', 'self',  'note', mk_b),
      jsonb_build_object('item_id', i_c, 'status', 'needs_attention',                               'note', mk_c),
      jsonb_build_object('item_id', i_d, 'status', 'not_met',         'maintenance_route', 'refer', 'note', mk_d, 'urgent', true)));
    reset role; perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
    if not (r->>'ok')::boolean then raise exception 'ABORT W2 save_answers: %', r; end if;
    res := res || format('INFO|W2 four answers saved: %s', r);

    -- ===== STEP 1: the first Submit must be REFUSED =====
    select count(*) into n_alert_global0 from public.system_alert;
    select count(*) into n_alert_urgent0 from public.system_alert where alert_type = 'walkthrough_urgent';
    perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true); set local role authenticated;
    r := public.walkthrough_submit(w2);
    reset role; perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
    select count(*) into n from public.walkthrough_answer where walkthrough_id = w2 and task_id is not null;
    select count(*) into n_alert_global1 from public.system_alert;
    select count(*) into n_alert_urgent1 from public.system_alert where alert_type = 'walkthrough_urgent';
    select count(*) into n_alert_w2 from public.system_alert al join public.walkthrough_answer a on a.id::text = al.source_entity_id and al.source_entity_type = 'walkthrough_answer' where a.walkthrough_id = w2;
    res := res || format('INFO|FIRST Submit (C still has no route) returned: %s', r);
    ok := (r->>'ok') = 'false' and n = 0 and n_alert_global1 = n_alert_global0 and n_alert_urgent1 = n_alert_urgent0 and n_alert_w2 = 0
          and (select status from public.walkthrough where id = w2) = 'draft';
    if not ok then
      raise exception 'ABORT step 1: the first Submit was NOT cleanly refused. ok=%, tasks linked to W2=%, system_alert %->% (walkthrough_urgent %->%, tied to W2 answers %), W2 status=%. The whole test stops here; everything is rolled back. Result: %',
        r->>'ok', n, n_alert_global0, n_alert_global1, n_alert_urgent0, n_alert_urgent1, n_alert_w2, (select status from public.walkthrough where id = w2), r; end if;
    res := res || format('PASS|STEP 1 first Submit REFUSED: ok=false, 0 tasks linked to W2, new alerts 0 (system_alert %s -> %s; walkthrough_urgent %s -> %s; tied to W2 answers %s), W2 still a draft',
      n_alert_global0, n_alert_global1, n_alert_urgent0, n_alert_urgent1, n_alert_w2);
    res := res || format('%s|STEP 1 the refusal names item C and the two boxes: %s',
      case when (r->>'error') like '%Still missing: Check home phone%' and (r->>'error') like '%Forward to leadership%' then 'PASS' else 'FAIL' end, r->>'error');

    -- ===== STEP 2: give C the route "refer", Submit =====
    own_w2 := public.overseer__repair_owner();
    res := res || format('INFO|overseer__repair_owner() just before the real Submit = %s', coalesce(names->>own_w2::text, 'NOBODY'));
    perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true); set local role authenticated;
    r := public.walkthrough_save_answers(w2, jsonb_build_array(jsonb_build_object('item_id', i_c, 'status', 'needs_attention', 'maintenance_route', 'refer', 'note', mk_c)));
    if not (r->>'ok')::boolean then reset role; raise exception 'ABORT W2 route for C: %', r; end if;
    r := public.walkthrough_submit(w2);
    reset role; perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
    res := res || format('INFO|SECOND Submit returned: %s', r);
    res := res || format('%s|STEP 2 Submit succeeded: ok=true, 4 tasks created, 1 urgent alert counted (D)',
      case when (r->>'ok')::boolean and (r->>'tasks_created')::int = 4 and (r->>'urgent_alerts')::int = 1 then 'PASS' else 'FAIL' end);

    -- ===== STEP 3: print routing per item =====
    for x in select k.lbl, k.item, k.code, k.route, k.urg from (values ('A', i_a, 'P34', 'refer', false), ('B', i_b, 'P22', 'self', false),
                                                                       ('C', i_c, 'P14', 'refer', false), ('D', i_d, 'P40', 'refer', true)) k(lbl, item, code, route, urg) loop
      select a.id, a.task_id, a.maintenance_route, a.urgent, a.note into ans from public.walkthrough_answer a where a.walkthrough_id = w2 and a.item_id = x.item;
      select t.* into tk from public.task t where t.id = ans.task_id;
      res := res || format('ROW|W2 item %s (%s) saved route=%s urgent=%s|TASK assignee=%s | title=%s | due=%s | priority=%s | status=%s | repair_state row=%s | description=%s',
        x.lbl, x.code, coalesce(ans.maintenance_route, 'NULL'), ans.urgent, coalesce(names->>tk.assigned_to::text, 'NOBODY'), tk.title, tk.due_date, tk.priority, tk.status,
        exists (select 1 from public.overseer_repair_state s where s.task_id = tk.id), replace(tk.description, E'\n', ' / '));
      for y in select e.event, e.to_status, e.detail, e.actor_id from public.task_event e where e.task_id = tk.id order by e.created_at loop
        res := res || format('ROW|W2 item %s task_event|%s -> %s | actor=%s | %s', x.lbl, y.event, coalesce(y.to_status, ''), coalesce(names->>y.actor_id::text, 'NOBODY'), coalesce(y.detail, ''));
      end loop;
      for y in select al.alert_type, al.severity, al.assigned_role, al.notify_roles, al.assigned_to_user_id::text as assigned_to_user_id, al.resolved_at, al.title from public.system_alert al
                where al.source_entity_type = 'walkthrough_answer' and al.source_entity_id = ans.id::text order by al.assigned_role nulls last, al.assigned_to_user_id::text loop
        res := res || format('ROW|W2 item %s system_alert|%s severity=%s to=%s notify=%s open=%s | %s', x.lbl, y.alert_type, y.severity,
          coalesce('role ' || y.assigned_role, 'user ' || coalesce(names->>y.assigned_to_user_id, y.assigned_to_user_id)), coalesce(y.notify_roles::text, '-'), y.resolved_at is null, y.title);
      end loop;
      for y in select o.recipient_user_id, o.subject, o.sent_at from public.overseer_urgent_outbox o where o.answer_id = ans.id order by o.recipient_user_id loop
        res := res || format('ROW|W2 item %s urgent outbox notice|for %s | waiting=%s | %s', x.lbl, names->>y.recipient_user_id::text, y.sent_at is null, y.subject);
      end loop;

      -- expected from the code (migration 20261204012000) vs what happened
      res := res || format('%s|W2 %s assignee: code says %s -> got %s', case when tk.assigned_to is not distinct from (case when x.route = 'refer' then own_w2 else c_over end) then 'PASS' else 'FAIL' end,
        x.lbl, case when x.route = 'refer' then 'the Maintenance Primary (overseer__repair_owner)' else 'the overseer herself' end, coalesce(names->>tk.assigned_to::text, 'NOBODY'));
      res := res || format('%s|W2 %s repair_state row: code says %s', case when exists (select 1 from public.overseer_repair_state s where s.task_id = tk.id) = (x.route = 'refer') then 'PASS' else 'FAIL' end,
        x.lbl, case when x.route = 'refer' then 'one row (forwarded)' else 'none (I''ll handle it)' end);
      res := res || format('%s|W2 %s priority/due/status: code says %s / %s / pending', case when tk.priority = case when x.urg then 'high' else 'normal' end and tk.due_date = public.overseer__thursday(d2) and tk.status = 'pending' then 'PASS' else 'FAIL' end,
        x.lbl, case when x.urg then 'high' else 'normal' end, public.overseer__thursday(d2));
      res := res || format('%s|W2 %s task text: code says %s', case when (tk.description like '%Decide: handle it yourself%') = false
                                                                    and exists (select 1 from public.task_event e where e.task_id = tk.id and e.detail like case when x.route = 'refer' then '%(forwarded to leadership)%' else '%(the overseer is handling it)%' end)
                                                               then 'PASS' else 'FAIL' end,
        x.lbl, case when x.route = 'refer' then 'no "Decide:" line, event says "(forwarded to leadership)"' else 'no "Decide:" line, event says "(the overseer is handling it)"' end);
      -- urgent alerts: role alert for any urgent; member alerts and notices only when forwarded
      select count(*) into n from public.system_alert al where al.source_entity_type = 'walkthrough_answer' and al.source_entity_id = ans.id::text and al.assigned_role = 'home_director'
         and al.severity = 'critical' and al.alert_type = 'walkthrough_urgent' and to_jsonb(al.notify_roles) = '["home_director", "compliance_manager"]'::jsonb;
      res := res || format('%s|W2 %s role alert to home director + team leads: code says %s', case when n = (case when x.urg then 1 else 0 end) then 'PASS' else 'FAIL' end, x.lbl, case when x.urg then 'exactly 1 (critical)' else 'none' end);
      select coalesce(array_agg(al.assigned_to_user_id::text order by al.assigned_to_user_id::text), '{}') into act_mem from public.system_alert al
       where al.source_entity_type = 'walkthrough_answer' and al.source_entity_id = ans.id::text and al.assigned_to_user_id is not null;
      select coalesce(array_agg(m.user_id::text order by m.user_id::text), '{}') into exp_mem from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
       where x.urg and x.route = 'refer' and m.active and coalesce(up.is_active, false)
         and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and fa.assigned_role in ('home_director', 'compliance_manager'));
      res := res || format('%s|W2 %s Maintenance-member alerts: code says %s -> expected [%s] got [%s]', case when exp_mem = act_mem then 'PASS' else 'FAIL' end, x.lbl,
        case when x.urg and x.route = 'refer' then 'one per active member not already a home director / team lead' else 'none' end,
        (select coalesce(string_agg(names->>q, ', '), '') from unnest(exp_mem) q), (select coalesce(string_agg(coalesce(names->>q, q), ', '), '') from unnest(act_mem) q));
      select coalesce(array_agg(o.recipient_user_id order by o.recipient_user_id), '{}') into act_rec from public.overseer_urgent_outbox o where o.answer_id = ans.id;
      select coalesce(array_agg(q.id order by q.id), '{}') into exp_rec from (
        select up.id from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email)
         where x.urg and fa.assigned_role in ('home_director', 'compliance_manager') and coalesce(up.is_active, false)
        union
        select m.user_id from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
         where x.urg and x.route = 'refer' and m.active and coalesce(up.is_active, false)) q;
      res := res || format('%s|W2 %s urgent outbox notices: code says %s -> expected [%s] got [%s]', case when exp_rec = act_rec then 'PASS' else 'FAIL' end, x.lbl,
        case when x.urg then 'one per active home director / team lead, plus members when forwarded' else 'none (not urgent)' end,
        (select coalesce(string_agg(names->>q::text, ', '), '') from unnest(exp_rec) q), (select coalesce(string_agg(names->>q::text, ', '), '') from unnest(act_rec) q));
    end loop;

    -- every NEW system_alert / outbox row since the snapshot, tied to this test or not
    for y in select al.alert_type, al.severity, al.assigned_role, al.assigned_to_user_id::text as assigned_to_user_id, al.resolved_at, al.source_entity_type, al.source_entity_id::text as source_entity_id, al.title
               from public.system_alert al where al.id <> all (alert_before) order by al.alert_type, al.assigned_role nulls last, al.assigned_to_user_id::text loop
      res := res || format('ROW|NEW system_alert since snapshot|%s severity=%s to=%s open=%s source=%s tied_to_W2_answer=%s | %s', y.alert_type, y.severity,
        coalesce('role ' || y.assigned_role, 'user ' || coalesce(names->>y.assigned_to_user_id, y.assigned_to_user_id, '?')), y.resolved_at is null, coalesce(y.source_entity_type, '-'),
        exists (select 1 from public.walkthrough_answer a where a.walkthrough_id = w2 and a.id::text = y.source_entity_id), y.title);
    end loop;
    select count(*) into n from public.system_alert al where al.id <> all (alert_before);
    select count(*) into n_alert_w2 from public.system_alert al join public.walkthrough_answer a on a.id::text = al.source_entity_id and al.source_entity_type = 'walkthrough_answer' where a.walkthrough_id = w2;
    res := res || format('%s|every new system_alert since the snapshot (%s) is tied to a W2 answer (%s); any difference is shown above as unrelated live activity', case when n = n_alert_w2 then 'PASS' else 'INFO' end, n, n_alert_w2);
    for y in select o.recipient_user_id, o.subject from public.overseer_urgent_outbox o where o.id <> all (outbox_before) order by o.recipient_user_id loop
      res := res || format('ROW|NEW urgent outbox notice since snapshot|for %s | %s', names->>y.recipient_user_id::text, y.subject);
    end loop;

    -- markers: searched SEPARATELY in task descriptions, system_alert, notices (and task_event)
    for x in select * from (values ('A', mk_a), ('B', mk_b), ('C', mk_c), ('D', mk_d)) k(lbl, mk) loop
      res := res || format('%s|marker %s (%s): task.description=%s | system_alert title/description=%s | overseer_urgent_outbox subject/body=%s | task_event.detail=%s  (code: the note is copied into the task description only)',
        case when (select count(*) from public.task where description like '%' || x.mk || '%') = 1
              and (select count(*) from public.system_alert where title like '%' || x.mk || '%' or description like '%' || x.mk || '%') = 0
              and (select count(*) from public.overseer_urgent_outbox where subject like '%' || x.mk || '%' or body like '%' || x.mk || '%') = 0 then 'PASS' else 'FAIL' end,
        x.lbl, x.mk,
        (select count(*) from public.task where description like '%' || x.mk || '%'),
        (select count(*) from public.system_alert where title like '%' || x.mk || '%' or description like '%' || x.mk || '%'),
        (select count(*) from public.overseer_urgent_outbox where subject like '%' || x.mk || '%' or body like '%' || x.mk || '%'),
        (select count(*) from public.task_event where detail like '%' || x.mk || '%'));
    end loop;

    -- ===== W3: one refer answer, Pio set inactive INSIDE the block =====
    own_w3_before := public.overseer__repair_owner();
    res := res || format('INFO|W3: overseer__repair_owner() BEFORE deactivating Pio = %s', coalesce(names->>own_w3_before::text, 'NOBODY'));
    res := res || format('INFO|OWNER PHASE before the admin update: current_user=%s auth.uid()=%s', current_user, coalesce(auth.uid()::text, 'NULL'));
    begin
      update public.user_profile set is_active = false where id = v_pio;
      get diagnostics n = row_count;
      res := res || format('%s|W3 Pio set is_active=false as the owner role (rows updated=%s; now %s)', case when n = 1 then 'PASS' else 'FAIL' end, n, (select is_active from public.user_profile where id = v_pio));
    exception when others then
      v_w3_skip := true;
      res := res || format('FAIL|W3 could not deactivate Pio: %s (%s). The rest of W3 is skipped; W2 results above stand.', sqlerrm, sqlstate);
    end;
    if not v_w3_skip then
      for x in select l.action, l.status, l.requested_by from public.auth_lock_request l where l.user_id = v_pio order by l.created_at desc, l.id limit 3 loop
        res := res || format('ROW|auth_lock_request for Pio (newest first)|action=%s status=%s requested_by=%s', x.action, x.status, coalesce(names->>x.requested_by::text, 'NOBODY'));
      end loop;
      own_w3_after := public.overseer__repair_owner();
      res := res || format('INFO|W3: overseer__repair_owner() AFTER deactivating Pio = %s', coalesce(names->>own_w3_after::text, 'NOBODY'));
      res := res || case when own_w3_before = v_pio
        then format('%s|W3 the repair owner moved away from Pio (code: an inactive Primary is skipped, then the oldest active executive director = %s)',
                    case when own_w3_after is distinct from v_pio then 'PASS' else 'FAIL' end, coalesce(names->>fallback_ed::text, 'NOBODY'))
        else 'INFO|W3 Pio was NOT the repair owner before, so deactivating him cannot change who owns a forwarded repair (the fallback is not exercised)' end;

      perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true); set local role authenticated;
      r := public.walkthrough_start(v_fac, d3, gen_random_uuid());
      reset role; perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
      w3 := (r->'walkthrough'->>'id')::uuid;
      if w3 is null or w3 = any (pre_ids) or w3 = w2 or not exists (select 1 from public.walkthrough where id = w3 and status = 'draft' and walkthrough_date = d3 and week_start = wk3 and overseer_id = c_over) then
        raise exception 'ABORT W3: walkthrough_start did not create a fresh draft (returned %: %). Stopping before touching it.', w3, r; end if;
      res := res || format('PASS|W3 is a NEW draft (%s) dated %s, week %s', w3, d3, wk3);
      perform set_config('request.jwt.claims', json_build_object('sub', c_over, 'role', 'authenticated')::text, true); set local role authenticated;
      r := public.walkthrough_stamp_arrival(w3, w3 || '/' || gen_random_uuid() || '.jpg');   if not (r->>'ok')::boolean then reset role; raise exception 'ABORT W3 arrival: %', r; end if;
      r := public.walkthrough_stamp_departure(w3, w3 || '/' || gen_random_uuid() || '.jpg'); if not (r->>'ok')::boolean then reset role; raise exception 'ABORT W3 departure: %', r; end if;
      r := public.walkthrough_save_answers(w3, jsonb_build_array(jsonb_build_object('item_id', i_a, 'status', 'needs_attention', 'maintenance_route', 'refer', 'note', mk_e)));
      if not (r->>'ok')::boolean then reset role; raise exception 'ABORT W3 save_answers: %', r; end if;
      r := public.walkthrough_submit(w3);
      reset role; perform set_config('request.jwt.claims', coalesce(orig_claims, ''), true);
      res := res || format('INFO|W3 Submit returned: %s', r);
      select a.id, a.task_id into ans from public.walkthrough_answer a where a.walkthrough_id = w3 and a.item_id = i_a;
      select t.* into tk from public.task t where t.id = ans.task_id;
      res := res || format('ROW|W3 task|assignee=%s | title=%s | due=%s | priority=%s | status=%s | repair_state row=%s | description=%s | routing_warning=%s', coalesce(names->>tk.assigned_to::text, 'NOBODY'),
        tk.title, tk.due_date, tk.priority, tk.status, exists (select 1 from public.overseer_repair_state s where s.task_id = tk.id), replace(tk.description, E'\n', ' / '), r->>'routing_warning');
      for y in select e.event, e.to_status, e.detail from public.task_event e where e.task_id = tk.id order by e.created_at loop
        res := res || format('ROW|W3 task_event|%s -> %s | %s', y.event, coalesce(y.to_status, ''), coalesce(y.detail, ''));
      end loop;
      res := res || format('%s|W3 assignee: code says overseer__repair_owner() at Submit time (%s) and NOT the inactive Pio -> got %s',
        case when tk.assigned_to is not distinct from own_w3_after and tk.assigned_to is distinct from v_pio then 'PASS' else 'FAIL' end, coalesce(names->>own_w3_after::text, 'NOBODY'), coalesce(names->>tk.assigned_to::text, 'NOBODY'));
      res := res || format('%s|W3 marker %s: task.description=%s | system_alert=%s | outbox=%s', case when (select count(*) from public.task where description like '%' || mk_e || '%') = 1 then 'PASS' else 'FAIL' end,
        mk_e, (select count(*) from public.task where description like '%' || mk_e || '%'),
        (select count(*) from public.system_alert where title like '%' || mk_e || '%' or description like '%' || mk_e || '%'),
        (select count(*) from public.overseer_urgent_outbox where subject like '%' || mk_e || '%' or body like '%' || mk_e || '%'));
    end if;

    -- ===== her existing walkthroughs were never touched; inside-block totals =====
    select coalesce(md5(string_agg(md5(to_jsonb(w)::text), ',' order by w.id)), '-') into fp_w_after from public.walkthrough w where w.overseer_id = c_over and w.id = any (pre_ids);
    select coalesce(md5(string_agg(md5(to_jsonb(a)::text), ',' order by a.id)), '-') into fp_a_after from public.walkthrough_answer a join public.walkthrough w on w.id = a.walkthrough_id where w.overseer_id = c_over and w.id = any (pre_ids);
    res := res || format('%s|her %s pre-existing walkthrough(s) and their answers are byte-identical inside the block (rows md5 %s = %s, answers md5 %s = %s)',
      case when fp_w_before = fp_w_after and fp_a_before = fp_a_after then 'PASS' else 'FAIL' end, cardinality(pre_ids), fp_w_before, fp_w_after, fp_a_before, fp_a_after);
    res := res || format('INFO|INSIDE the block (before the rollback) the test created: task +%s, task_event +%s, system_alert +%s, walkthrough +%s, answer +%s, repair_state +%s, auth_lock_request +%s, outbox +%s',
      (select count(*) from public.task) - c_task0, (select count(*) from public.task_event) - c_event0, (select count(*) from public.system_alert) - c_alert0, (select count(*) from public.walkthrough) - c_wt0,
      (select count(*) from public.walkthrough_answer) - c_ans0, (select count(*) from public.overseer_repair_state) - c_rep0, (select count(*) from public.auth_lock_request) - c_lock0, (select count(*) from public.overseer_urgent_outbox) - c_out0);
    res := res || format('INFO|END OF BLOCK as seen: current_user=%s auth.uid()=%s', current_user, coalesce(auth.uid()::text, 'NULL'));
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_ctx = pg_exception_context;
    v_abort := true;
    reset role;
    res := res || format('%s|%s (sqlstate %s)%s', case when v_msg like 'ABORT%' then 'ABORT' else 'ERROR' end, v_msg, v_state,
                         case when v_msg like 'ABORT%' then '' else ' | context: ' || replace(coalesce(v_ctx, ''), E'\n', ' <- ') end);
  end;

  select count(*) filter (where l like 'PASS|%'), count(*) filter (where l like 'FAIL|%' or l like 'ERROR|%') into n_pass, n_fail from unnest(res) l;
  v_head := case when v_abort then 'TEST DID NOT COMPLETE (see the ABORT/ERROR line)' else 'TEST COMPLETED' end;
  out := format(E'ROLLED BACK ON PURPOSE (this exception is the rollback)\n%s\nPASS=%s FAIL/ERROR=%s\n', v_head, n_pass, n_fail)
         || coalesce((select string_agg(l, E'\n') from unnest(res) l where l like 'FAIL|%' or l like 'ERROR|%' or l like 'ABORT|%'), '(no FAIL / ERROR / ABORT lines)')
         || E'\n---\n' || coalesce((select string_agg(l, E'\n') from unnest(res) l), '');
  raise exception '%', out;
end $t$;
