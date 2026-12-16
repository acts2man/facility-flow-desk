-- Scorecard core (S3a) + item seed: ROLLED-BACK proof for the LIVE database, by real role.
-- THIS IS PROVEN WHEN: on live, inside one transaction that always ends in RAISE EXCEPTION, with the overseer rules migration, the scorecard
-- core migration and the item seed applied inside that same transaction (none is applied to live), real logins show that
--   (a) the four scorecard tables are closed (row security on, no policy, no grant to anon / signed-in / PUBLIC); the 7 client functions are callable by
--       signed-in logins only, and the 13 internal functions by nobody but the owner and service_role,
--   (b) the seed is 21 items (7 resident, 6 facility, 8 staff) with 26 source links, every source naming a real walkthrough question,
--   (c) accountant, home admin, caregiver, anon and an overseer who does NOT hold the home are refused (42501) where they should be, leadership can read
--       but never write, and a Practice scorecard is private to its overseer,
--   (d) a scorecard reads the answers of the submitted walkthrough for that home and week (worst answer wins), a missing walkthrough says so, the same
--       request key gives the same scorecard, a second scorecard for the same home / kind / week is refused, submit waits for the portal window, an
--       incomplete scorecard is refused with the list of what is missing, and a complete one submits once with the gap flag raised when it should be,
--   (e) late work days count only from the week in the late_flags_start_week rule (2026-12-14), and the page_open.scorecard switch is still "false"
--       while all of the above works (the functions do not read it; the screen does),
--   (f) scorecards create NO task and NO alert, and touch no pay or payment table, and
--   (g) nothing is left behind after the rollback (separate read-only selects before and after).
-- Run as ONE batch built by guard_build.py (commit guard, timeouts, md5 of every segment checked inside the database):
--   segments in order: s1 = overseer rules migration, core = scorecard core migration (ASCII-folded), seed = item seed migration, proof = this file.
--   Never apply_migration, never commit.
-- Pure SQL, no transaction statement. Results come back in the exception text. It prints no resident name and no email.
-- Inside the transaction only: a login with no role row gets a caregiver role row, the overseer gets Practice access, the portal window is set,
-- and one submitted walkthrough (3 answers) is inserted for a quiet week in 2027. Nothing is updated or deleted that existed before.

create schema proof_t;
create table proof_t.r (n serial primary key, label text not null, status text not null, detail text);
create table proof_t.seat (role text primary key, uid uuid not null, email text not null);
create table proof_t.pick (o uuid, home uuid, o2 uuid, w date, sid uuid, pid uuid, t0 int, t1 int, a0 int, a1 int);

create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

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

-- ------------------------------------------------------------------------------------------------------------------ setup
insert into proof_t.pick (o, home)
select up.id, f.id
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
  join public.user_facility_access u on (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email))
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
 where coalesce(up.is_active, false)
 order by up.id, f.id limit 1;

do $fx$
declare p proof_t.pick; v_uid uuid; v_email text;
begin
  select * into p from proof_t.pick;
  if p.o is null then raise exception 'FIXTURE: no active overseer holds an active home. Nothing was checked.'; end if;
  update proof_t.pick set w = date '2027-03-01';
  update proof_t.pick set o2 = (select up.id from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) and fa.assigned_role = 'home_overseer'
     where coalesce(up.is_active, false) and up.id <> p.o
       and not exists (select 1 from public.user_facility_access u where u.facility_id = p.home and (u.user_id = up.id or lower(coalesce(u.user_email, '')) = lower(up.email)))
     order by up.id limit 1);
  insert into proof_t.seat (role, uid, email) select 'home_overseer', up.id, up.email from public.user_profile up where up.id = p.o;
  insert into proof_t.seat (role, uid, email) select 'overseer_other', up.id, up.email from public.user_profile up, proof_t.pick k where up.id = k.o2;
  insert into proof_t.seat (role, uid, email)
  select r.role, s.id, s.email
    from (values ('compliance_manager'), ('home_director'), ('executive_director'), ('accounting_manager'), ('home_admin'), ('app_manager')) r(role)
    cross join lateral (
      select up.id, up.email from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where fa.assigned_role = r.role and coalesce(up.is_active, false) and up.email is not null
       order by (up.role = 'admin'), up.created_at, up.id limit 1) s;
  select up.id, up.email into v_uid, v_email from public.user_profile up
   where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin'
     and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email))
   order by up.created_at, up.id limit 1;
  if v_uid is null then raise exception 'FIXTURE: no active login without a role row exists to borrow as the caregiver. Nothing was checked.'; end if;
  insert into public.functional_assignment (user_email, assigned_role) values (v_email, 'caregiver');
  insert into proof_t.seat (role, uid, email) values ('caregiver', v_uid, v_email);
  insert into public.overseer_practice_access (user_id) select o from proof_t.pick;
  -- the portal is open today (Pacific) inside this transaction
  update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
end $fx$;

-- ------------------------------------------------------------------------------------------------------------------ proof
do $proof$
declare
  p proof_t.pick; tb text; fn text; v text; j jsonb; s record; sid uuid; pid uuid; key1 uuid := gen_random_uuid(); key2 uuid := gen_random_uuid(); key3 uuid := gen_random_uuid();
  wid uuid; n int; sc public.scorecard; ans jsonb; others text;
  tables text[] := array['scorecard_item', 'scorecard_item_source', 'scorecard', 'scorecard_answer'];
  client text[] := array['public.scorecard_items_list(text)', 'public.scorecard_start(uuid,text,date,uuid)', 'public.scorecard_save(uuid,jsonb,text)',
                         'public.scorecard_submit(uuid)', 'public.scorecard_get(uuid)', 'public.scorecard_list_for_home(uuid,date,integer)',
                         'public.scorecard_week_overview(date)'];
  internal text[] := array['overseer__rule', 'overseer__scorecard_due', 'overseer_late_work_days', 'walkthrough_latest_answer', 'overseer__scorecard_after_submit',
                           'overseer__scorecard_walkthrough', 'overseer__scorecard_prefill', 'overseer__scorecard_refresh', 'overseer__scorecard_item_issue',
                           'overseer__scorecard_msg', 'overseer__sc_late', 'overseer__sc_json', 'overseer__sc_scores'];
  n_int int; n_open int;
  lead_roles text[] := array['compliance_manager', 'home_director', 'executive_director', 'app_manager'];
  blocked_roles text[] := array['accounting_manager', 'home_admin', 'caregiver'];
  v_role text; v_uid uuid;
begin
  select * into p from proof_t.pick;

  -- (a) catalogue
  foreach tb in array tables loop
    perform proof_t.ok('a: ' || tb || ' row security on, no policy, no grant to anon / authenticated / PUBLIC',
      (select relrowsecurity from pg_class where oid = ('public.' || tb)::regclass)
      and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = tb)
      and not has_table_privilege('anon', 'public.' || tb, 'select,insert,update,delete,truncate,references,trigger')
      and not has_table_privilege('authenticated', 'public.' || tb, 'select,insert,update,delete,truncate,references,trigger')
      and not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = ('public.' || tb)::regclass and a.grantee = 0));
  end loop;
  foreach fn in array client loop
    perform proof_t.ok('a: anon cannot, signed-in can execute ' || fn, not has_function_privilege('anon', fn, 'execute') and has_function_privilege('authenticated', fn, 'execute'));
    perform proof_t.ok('a: PUBLIC cannot execute ' || fn, not exists (select 1 from pg_proc q, aclexplode(coalesce(q.proacl, acldefault('f', q.proowner))) a where q.oid = fn::regprocedure and a.grantee = 0));
  end loop;
  select count(*), count(*) filter (where has_function_privilege('anon', q.oid, 'execute') or has_function_privilege('authenticated', q.oid, 'execute')
         or exists (select 1 from aclexplode(coalesce(q.proacl, acldefault('f', q.proowner))) a where a.grantee = 0))
    into n_int, n_open from pg_proc q where q.pronamespace = 'public'::regnamespace and q.proname = any (internal);
  perform proof_t.ok('a: all 13 internal functions exist and none is callable by anon, signed-in logins or PUBLIC', n_int = 13 and n_open = 0, n_int || ' found, ' || n_open || ' open');
  perform proof_t.ok('a: a signed-in login cannot read or write a scorecard table directly',
    proof_t.try(p.o, 'select count(*)::text from public.scorecard') = 'err:42501'
    and proof_t.try(p.o, 'select count(*)::text from public.scorecard_item') = 'err:42501'
    and proof_t.try(p.o, 'insert into public.scorecard_item (code, scorecard, sort, label, kind) values (''ZZ'', ''resident'', 1, ''x'', ''rated'')') = 'err:42501');

  -- (b) the seed
  perform proof_t.ok('b: 21 items: 7 resident, 6 facility, 8 staff',
    (select count(*) from public.scorecard_item where active) = 21
    and (select count(*) from public.scorecard_item where scorecard = 'resident') = 7
    and (select count(*) from public.scorecard_item where scorecard = 'facility') = 6
    and (select count(*) from public.scorecard_item where scorecard = 'staff') = 8);
  perform proof_t.ok('b: 26 source links and every one names a real walkthrough question',
    (select count(*) from public.scorecard_item_source) = 26
    and not exists (select 1 from public.scorecard_item_source x where not exists (select 1 from public.walkthrough_item w where w.code = x.walkthrough_item_code)));
  perform proof_t.ok('b: three rating-only items (RES-7, FAC-6, STF-8) and one item that starts N/A (STF-3)',
    (select count(*) from public.scorecard_item where kind = 'rating_only') = 3 and (select count(*) from public.scorecard_item where starts_na) = 1);

  -- (c1) who can list the items and the week overview
  for s in select * from proof_t.seat loop
    v := proof_t.try(s.uid, 'select public.scorecard_items_list()::text');
    perform proof_t.ok('c: items list for ' || s.role || ' is ' || case when s.role in ('home_overseer', 'overseer_other') or s.role = any (lead_roles) then 'allowed' else 'refused' end,
      case when s.role in ('home_overseer', 'overseer_other') or s.role = any (lead_roles) then v like 'ok:%' else v = 'err:42501' end, v);
    v := proof_t.try(s.uid, format('select public.scorecard_week_overview(%L)::text', p.w));
    perform proof_t.ok('c: week overview for ' || s.role || ' is ' || case when s.role = any (lead_roles) then 'allowed' else 'refused' end,
      case when s.role = any (lead_roles) then v like 'ok:%' else v = 'err:42501' end, v);
  end loop;
  perform proof_t.ok('c: anon is refused on all 7 client functions',
    proof_t.try(null, 'select public.scorecard_items_list()::text', 'anon') = 'err:42501'
    and proof_t.try(null, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', p.home, p.w, gen_random_uuid()), 'anon') = 'err:42501'
    and proof_t.try(null, format('select public.scorecard_save(%L,''[]''::jsonb)::text', gen_random_uuid()), 'anon') = 'err:42501'
    and proof_t.try(null, format('select public.scorecard_submit(%L)::text', gen_random_uuid()), 'anon') = 'err:42501'
    and proof_t.try(null, format('select public.scorecard_get(%L)::text', gen_random_uuid()), 'anon') = 'err:42501'
    and proof_t.try(null, format('select public.scorecard_list_for_home(%L)::text', p.home), 'anon') = 'err:42501'
    and proof_t.try(null, format('select public.scorecard_week_overview(%L)::text', p.w), 'anon') = 'err:42501');

  -- (c2) start is the overseer's only; refused for everyone else, the overseer of another home, and leadership
  for s in select * from proof_t.seat where role <> 'home_overseer' loop
    v := proof_t.try(s.uid, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', p.home, p.w, gen_random_uuid()));
    perform proof_t.ok('c: start on the home is refused for ' || s.role, v = 'err:42501', v);
    v := proof_t.try(s.uid, format('select public.scorecard_list_for_home(%L)::text', p.home));
    perform proof_t.ok('c: list for the home is ' || case when s.role = any (lead_roles) then 'allowed' else 'refused' end || ' for ' || s.role,
      case when s.role = any (lead_roles) then v like 'ok:%' else v = 'err:42501' end, v);
  end loop;

  -- (d) walkthrough prefill. One submitted walkthrough for a quiet week: C04 not met, R01 met, R02 met (all feed RES-2).
  select count(*) into n from public.task; update proof_t.pick set t0 = n;
  select count(*) into n from public.system_alert; update proof_t.pick set a0 = n;
  insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status, submitted_at)
  values (p.home, false, p.o, gen_random_uuid(), p.w, p.w, 'submitted', now()) returning id into wid;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status)
  select wid, w.id, case w.code when 'C04' then 'not_met' else 'met' end from public.walkthrough_item w where w.code in ('C04', 'R01', 'R02');
  select count(*) into n from public.task; update proof_t.pick set t1 = n;
  select count(*) into n from public.system_alert; update proof_t.pick set a1 = n;

  v := proof_t.try(p.o, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', p.home, p.w, key1));
  j := proof_t.j(v); sid := (j -> 'scorecard' ->> 'id')::uuid;
  perform proof_t.ok('d: the overseer starts a resident scorecard and it is a draft that sees the walkthrough', (j ->> 'ok')::boolean and (j ->> 'no_walkthrough')::boolean is false and j -> 'scorecard' ->> 'status' = 'draft', v);
  perform proof_t.ok('d: RES-2 reads "not met" (worst of not met / met / met), worth 1 point; RES-1 has no answer to read',
    exists (select 1 from jsonb_array_elements(j -> 'prefill') e where e ->> 'item_code' = 'RES-2' and e ->> 'computed_status' = 'not_met' and (e ->> 'computed_points')::int = 1)
    and exists (select 1 from jsonb_array_elements(j -> 'prefill') e where e ->> 'item_code' = 'RES-1' and e ->> 'computed_status' is null), v);
  perform proof_t.ok('d: the due date is the Friday of that week', (select due_date from public.scorecard where id = sid) = date '2027-03-05');
  v := proof_t.try(p.o, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', p.home, p.w, key1));
  perform proof_t.ok('d: the same request key returns the same scorecard', (proof_t.j(v) -> 'scorecard' ->> 'id')::uuid = sid, v);
  v := proof_t.try(p.o, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', p.home, p.w, key2));
  perform proof_t.ok('d: a second resident scorecard for the same home and week is refused (already_exists)', proof_t.j(v) ->> 'code' = 'already_exists', v);
  v := proof_t.try(p.o, format('select public.scorecard_start(%L,''resident'',%L,%L)::text', p.home, p.w + 1, key3));
  perform proof_t.ok('d: a week that does not start on a Monday is refused (wrong_week)', proof_t.j(v) ->> 'code' = 'wrong_week', v);
  v := proof_t.try(p.o, format('select public.scorecard_start(%L,''facility'',%L,%L)::text', p.home, p.w, gen_random_uuid()));
  perform proof_t.ok('d: a facility scorecard for the same week has no resident-style clash, and says whether a walkthrough exists',
    (proof_t.j(v) ->> 'ok')::boolean and (proof_t.j(v) ->> 'no_walkthrough')::boolean is false, v);

  v := proof_t.try(p.o, format('select public.scorecard_submit(%L)::text', sid));
  j := proof_t.j(v);
  perform proof_t.ok('d: submitting an empty scorecard is refused with a list of what is missing (7 items)', j ->> 'code' = 'blockers' and jsonb_array_length(j -> 'blockers') = 7, v);

  -- answers: six rated items "met" 9, the rating-only item 8
  v := proof_t.try(p.o, format('select public.scorecard_save(%L,%L::jsonb,%L)::text', sid,
    '[{"item_code":"RES-1","status":"met","rating":9},{"item_code":"RES-2","status":"met","rating":9},{"item_code":"RES-3","status":"met","rating":9},{"item_code":"RES-4","status":"met","rating":9},{"item_code":"RES-5","status":"met","rating":9},{"item_code":"RES-6","status":"met","rating":9},{"item_code":"RES-7","rating":8}]',
    'proof notes'));
  perform proof_t.ok('d: save keeps 7 answers with no warnings', (proof_t.j(v) ->> 'saved')::int = 7 and jsonb_array_length(proof_t.j(v) -> 'warnings') = 0, v);
  v := proof_t.try(p.o, format('select public.scorecard_save(%L,%L::jsonb)::text', sid, '[{"item_code":"RES-3","status":"not_met","rating":9}]'));
  perform proof_t.ok('d: a rating that disagrees with its status and has no reason gets a warning', jsonb_array_length(proof_t.j(v) -> 'warnings') >= 1, v);
  v := proof_t.try(p.o, format('select public.scorecard_save(%L,%L::jsonb)::text', sid, '[{"item_code":"RES-3","status":"met","rating":9}]'));

  -- the portal window: closed -> submit waits; open -> submit goes through
  update public.overseer_portal_settings set value = to_char(public.overseer__today() + 1, 'YYYY-MM-DD') where key = 'portal_opens_on';
  v := proof_t.try(p.o, format('select public.scorecard_submit(%L)::text', sid));
  perform proof_t.ok('d: submit before the portal opens waits (window_closed) and the scorecard stays a draft',
    proof_t.j(v) ->> 'code' = 'window_closed' and (select status from public.scorecard where id = sid) = 'draft', v);
  update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
  v := proof_t.try(p.o, format('select public.scorecard_submit(%L)::text', sid));
  j := proof_t.j(v);
  select * into sc from public.scorecard where id = sid;
  perform proof_t.ok('d: a complete scorecard submits', (j ->> 'ok')::boolean and sc.status = 'submitted' and sc.submitted_at is not null, v);
  perform proof_t.ok('d: computed 1.00 (RES-2 only), overseer 9.00, gap 8.00, gap flag raised, 1 item counted',
    sc.computed_score = 1 and sc.overseer_score = 9 and sc.gap = 8 and sc.gap_flag and sc.counted_items = 1,
    coalesce(sc.computed_score::text, 'null') || '/' || coalesce(sc.overseer_score::text, 'null') || '/' || coalesce(sc.gap::text, 'null') || '/' || sc.gap_flag || '/' || sc.counted_items);
  v := proof_t.try(p.o, format('select public.scorecard_submit(%L)::text', sid));
  perform proof_t.ok('d: a second submit changes nothing (already_submitted)', (proof_t.j(v) ->> 'already_submitted')::boolean, v);
  v := proof_t.try(p.o, format('select public.scorecard_save(%L,%L::jsonb)::text', sid, '[{"item_code":"RES-1","rating":2}]'));
  perform proof_t.ok('d: save after submit is refused (already_submitted) and the rating is unchanged',
    proof_t.j(v) ->> 'code' = 'already_submitted' and (select rating from public.scorecard_answer where scorecard_id = sid and item_code = 'RES-1') = 9, v);

  -- (c3) who can read or write that submitted scorecard
  for s in select * from proof_t.seat loop
    v := proof_t.try(s.uid, format('select public.scorecard_get(%L)::text', sid));
    perform proof_t.ok('c: get the home''s scorecard is ' || case when s.role = 'home_overseer' or s.role = any (lead_roles) then 'allowed' else 'refused' end || ' for ' || s.role,
      case when s.role = 'home_overseer' or s.role = any (lead_roles) then v like 'ok:%' else v = 'err:42501' end, v);
    if s.role <> 'home_overseer' then
      v := proof_t.try(s.uid, format('select public.scorecard_save(%L,''[]''::jsonb)::text', sid));
      perform proof_t.ok('c: save on that scorecard is refused for ' || s.role, v = 'err:42501', v);
      v := proof_t.try(s.uid, format('select public.scorecard_submit(%L)::text', sid));
      perform proof_t.ok('c: submit on that scorecard is refused for ' || s.role, v = 'err:42501', v);
    end if;
  end loop;

  -- no walkthrough for another week: says so, and a scorecard with no walkthrough submits with no comparison and no flag
  v := proof_t.try(p.o, format('select public.scorecard_start(%L,''staff'',%L,%L)::text', p.home, p.w + 7, gen_random_uuid()));
  j := proof_t.j(v); pid := (j -> 'scorecard' ->> 'id')::uuid;
  perform proof_t.ok('d: a week with no walkthrough says so (no_walkthrough)', (j ->> 'no_walkthrough')::boolean, v);
  v := proof_t.try(p.o, format('select public.scorecard_save(%L,%L::jsonb)::text', pid,
    '[{"item_code":"STF-1","status":"met","rating":8},{"item_code":"STF-2","status":"met","rating":8},{"item_code":"STF-3","status":"na"},{"item_code":"STF-4","status":"met","rating":8},{"item_code":"STF-5","status":"met","rating":8},{"item_code":"STF-6","status":"met","rating":8},{"item_code":"STF-7","status":"met","rating":8},{"item_code":"STF-8","rating":8}]'));
  v := proof_t.try(p.o, format('select public.scorecard_submit(%L)::text', pid));
  select * into sc from public.scorecard where id = pid;
  perform proof_t.ok('d: with no walkthrough it submits with no computed score, no gap and no flag, and STF-3 (N/A) is not counted',
    (proof_t.j(v) ->> 'ok')::boolean and sc.computed_score is null and sc.gap is null and not sc.gap_flag and sc.counted_items = 6 and sc.overseer_score = 8, v);

  -- (c4) Practice: private to the overseer who holds Practice access
  v := proof_t.try(p.o, format('select public.scorecard_start(null,''resident'',%L,%L)::text', p.w, gen_random_uuid()));
  j := proof_t.j(v); pid := (j -> 'scorecard' ->> 'id')::uuid;
  perform proof_t.ok('c: the overseer with Practice access starts a Practice scorecard', (j ->> 'ok')::boolean and (j -> 'scorecard' ->> 'is_practice')::boolean, v);
  perform proof_t.ok('c: the other overseer (no Practice access) is refused a Practice start',
    proof_t.try(p.o2, format('select public.scorecard_start(null,''resident'',%L,%L)::text', p.w, gen_random_uuid())) = 'err:42501');
  foreach v_role in array array['overseer_other', 'compliance_manager', 'home_director', 'executive_director', 'app_manager', 'accounting_manager', 'home_admin', 'caregiver'] loop
    select x.uid into v_uid from proof_t.seat x where x.role = v_role;
    perform proof_t.ok('c: ' || v_role || ' cannot read the overseer''s Practice scorecard', proof_t.try(v_uid, format('select public.scorecard_get(%L)::text', pid)) = 'err:42501');
  end loop;
  perform proof_t.ok('c: the Practice scorecard never appears in the leadership week overview',
    not exists (select 1 from jsonb_array_elements(proof_t.j(proof_t.try((select uid from proof_t.seat where role = 'executive_director'), format('select public.scorecard_week_overview(%L)::text', p.w))) -> 'homes') h,
                jsonb_each(h -> 'kinds') k where (k.value ->> 'id')::uuid = pid));
  perform proof_t.ok('c: the home''s real scorecard shows in the leadership week overview, flagged late-free (due in the future)',
    exists (select 1 from jsonb_array_elements(proof_t.j(proof_t.try((select uid from proof_t.seat where role = 'executive_director'), format('select public.scorecard_week_overview(%L)::text', p.w))) -> 'homes') h,
                jsonb_each(h -> 'kinds') k where (k.value ->> 'id')::uuid = sid and (k.value ->> 'late_work_days')::int = 0));

  -- (e) late work days start at the rule's week; the page switch is still off
  perform proof_t.ok('e: late_flags_start_week is 2026-12-14', public.overseer__rule('late_flags_start_week') #>> '{}' = '2026-12-14');
  perform proof_t.ok('e: a due date in the week of 2026-12-07 never counts as late (0), even long after',
    public.overseer_late_work_days(date '2026-12-11', date '2026-12-30') = 0);
  perform proof_t.ok('e: a due date in a later week counts work days only: Fri 2027-03-05 checked on Tue 2027-03-09 is 2 late work days',
    public.overseer_late_work_days(date '2027-03-05', date '2027-03-09') = 2);
  perform proof_t.ok('e: the page_open.scorecard switch is still "false" while every function above worked',
    (select value #>> '{}' from public.overseer_rule where key = 'page_open.scorecard') = 'false');

  -- (f) no task, no alert, no pay data
  select count(*) into n from public.task;
  perform proof_t.ok('f: scorecards created no task (task count unchanged since before the scorecards)', n = (select t1 from proof_t.pick), n || ' vs ' || (select t1 from proof_t.pick));
  select count(*) into n from public.system_alert;
  perform proof_t.ok('f: scorecards created no alert', n = (select a1 from proof_t.pick), n || ' vs ' || (select a1 from proof_t.pick));
  perform proof_t.ok('f: no scorecard function writes a pay or payment table (the migration text names none)',
    not exists (select 1 from pg_proc q where q.pronamespace = 'public'::regnamespace and (q.proname like 'scorecard\_%' or q.proname like 'overseer\_\_sc%' or q.proname like 'overseer\_\_scorecard%')
      and (q.prosrc ilike '%contractor_payment%' or q.prosrc ilike '%check_register%' or q.prosrc ilike '%payout%' or q.prosrc ilike '%accounting_payment%' or q.prosrc ilike '%insert into public.task%' or q.prosrc ilike '%system_alert%')));
  perform proof_t.ok('f: the inserted test walkthrough itself created no task or alert (a direct insert, as the database owner)', (select t1 - t0 from proof_t.pick) = 0 and (select a1 - a0 from proof_t.pick) = 0);
end $proof$;

-- ------------------------------------------------------------------------------------------------------------------ report (always raises)
do $rep$
declare v text;
begin
  select 'PASS=' || count(*) filter (where status = 'PASS') || ' FAIL=' || count(*) filter (where status = 'FAIL') || E'\n' ||
         coalesce(string_agg(label || ' :: ' || coalesce(detail, ''), E'\n' order by n) filter (where status = 'FAIL'), 'no failures') into v from proof_t.r;
  raise exception 'SCORECARD PROOF (rolled back): %', v;
end $rep$;
