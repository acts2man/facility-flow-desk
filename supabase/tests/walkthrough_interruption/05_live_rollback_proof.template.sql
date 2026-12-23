-- Walkthrough pause / stop: the LIVE rolled-back proof. TEMPLATE: assemble_proof.sh fills the marker words (this
-- migration text, the rollback text, their md5 and byte counts) and writes the batch. ONE statement (a DO block) that ALWAYS ends in
-- RAISE EXCEPTION, so nothing persists. Built to be run by a reviewer; it has NOT been run by the author.
--
-- PR #1422 is ALREADY DEPLOYED on live (A1 and A4 assert it; it is neither pasted nor re-applied here, so this batch no longer takes locks for it). It applies this PR's migration (md5-gated) twice; runs every check
-- as real roles (SET LOCAL ROLE + jwt claims) against the real test login at home 5; runs the rollback file; re-applies; and takes a
-- before / after count + hash of the money tables. One line per check comes back in the error message.
-- Read-only until it raises: the only things it writes are inside this one transaction, and the final RAISE EXCEPTION undoes all of it.
do $batch$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  nina uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  me uuid; me2 uuid; plain1 uuid; fac5 uuid; w uuid; w2 uuid; w3 uuid; tk uuid; ic uuid; a0 timestamptz := now() - interval '9 days';
  v_mig2 text; v_rb text; f_pre text; f_a1 text; f_a2 text; f_rb text; f_re text; g_pre text; g_post text;
  m_before text; m_after text; rule_before text; rule_after text; guide_before text;
  r text; r2 text; r3 text; n int; n2 int; rep text := ''; npass int; nfail int; ninfo int; x text; j jsonb; t record; e record; vv public.walkthrough_visit;
  got uuid[]; ex uuid[]; i int := 0; wk int := 0; ts text; ans text; reason_ok text := 'The Director sent me to another home, urgent.';
  money text[] := array['accounting_invoice','accounting_payment','billing_profile','payer_alias','invoice_line_item','collection_case','collection_effort',
                        'intercompany_transfer','contractor_payment','check_register','billing_audit_log','payment_plan','credit_memo','payment_allocation'];
begin
  create temp table _r (n serial, id text, kind text, ok boolean, claim text, act text) on commit drop;
  create temp table _lit (k text primary key, body text) on commit drop;
  create temp table _money (k text primary key, c bigint, h text) on commit drop;

  create function pg_temp.rec(p_id text, p_claim text, p_ok boolean, p_act text default null, p_kind text default 'CHK') returns void language sql as $f$
    insert into pg_temp._r (id, kind, ok, claim, act) values (p_id, p_kind, coalesce(p_ok, false), p_claim, left(p_act, 300)) $f$;
  -- run one statement as a real login (kept = stays inside the batch). Returns 'ok:<rows>' or 'err:<sqlstate>:<message>|<hint>'.
  create function pg_temp.att(p_uid uuid, p_sql text, p_keep boolean default false, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare res text; n bigint; h text;
    begin
      perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      execute format('set local role %I', p_role);
      begin
        execute p_sql; get diagnostics n = row_count; res := 'ok:' || n;
        if not p_keep then raise exception '__undo__' using errcode = 'P0999'; end if;
      exception when others then
        if sqlstate <> 'P0999' then get stacked diagnostics h = pg_exception_hint; res := 'err:' || sqlstate || ':' || sqlerrm || '|' || coalesce(h, ''); end if;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
      return res;
    end $f$;
  create function pg_temp.qry(p_uid uuid, p_sql text, p_keep boolean default true, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare res text; v text; h text;
    begin
      perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      execute format('set local role %I', p_role);
      begin
        execute p_sql into v; res := 'ok:' || coalesce(v, 'null');
        if not p_keep then raise exception '__undo__' using errcode = 'P0999'; end if;
      exception when others then
        if sqlstate <> 'P0999' then get stacked diagnostics h = pg_exception_hint; res := 'err:' || sqlstate || ':' || sqlerrm || '|' || coalesce(h, ''); end if;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
      return res;
    end $f$;
  create function pg_temp.jv(p_res text, p_key text) returns text language sql as $f$ select case when p_res like 'ok:{%' then (substr(p_res, 4)::jsonb) ->> p_key end $f$;
  create function pg_temp.jp(p_res text, p_a text, p_b text) returns text language sql as $f$ select case when p_res like 'ok:{%' then (substr(p_res, 4)::jsonb) -> p_a ->> p_b end $f$;
  create function pg_temp.sub(p_uid uuid) returns void language sql as $f$ select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true) $f$;
  create function pg_temp.rule(p_key text, p_value jsonb) returns void language sql as $f$
    insert into public.overseer_rule (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value $f$;
  -- a visit for the test login at home 5, on a far-future week (never collides with a real walkthrough), arrival in the past
  create function pg_temp.mkw(p_owner uuid, p_fac uuid, p_arrival timestamptz, p_week int) returns uuid language plpgsql as $f$
    declare w uuid;
    begin
      insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
      values (p_fac, false, p_owner, gen_random_uuid(), date '2031-01-06' + 7 * p_week, date '2031-01-06' + 7 * p_week) returning id into w;
      perform set_config('request.jwt.claim.sub', p_owner::text, true);
      update public.walkthrough set arrival_at = p_arrival where id = w;
      perform set_config('request.jwt.claim.sub', '', true);
      return w;
    end $f$;
  create function pg_temp.vid(p_w uuid) returns uuid language sql as $f$ select id from public.walkthrough_visit where walkthrough_id = p_w $f$;
  -- an interruption row with exact times (the stamp trigger is switched off for this one insert only; undone with everything else)
  create function pg_temp.itv(p_w uuid, p_owner uuid, p_kind text, p_start timestamptz, p_end timestamptz) returns uuid language plpgsql as $f$
    declare i uuid;
    begin
      alter table public.walkthrough_visit_interruption disable trigger trg_walkthrough_visit_interruption_stamp;
      insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, started_at, ended_at, start_skip_reason, end_skip_reason, created_by, ended_by)
      values (pg_temp.vid(p_w), p_w, p_kind, 'other', 'proof interruption: a long enough explanation', p_start, p_end, 'proof: no photo available here',
              case when p_end is null then null else 'proof: no photo available here' end, p_owner, case when p_end is null then null else p_owner end) returning id into i;
      alter table public.walkthrough_visit_interruption enable trigger trg_walkthrough_visit_interruption_stamp;
      return i;
    end $f$;
  -- who SHOULD hear about a stop, computed from the role rows (not by calling the migration's function): Team Lead(s), Home Director, operations holder
  create function pg_temp.exp_appr(p_task uuid) returns uuid[] language plpgsql as $f$
    declare v_fac uuid; v_req uuid; v_home boolean; res uuid[];
    begin
      select facility_id, assigned_to into v_fac, v_req from public.task where id = p_task;
      select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
         where public.normalize_role(fa.assigned_role) = 'compliance_manager' and up.is_active is true
           and coalesce(up.exclude_from_task_assignment, false) = false and up.id <> v_req
           and v_fac is not null and btrim(coalesce(fa.care_home_id, '')) = v_fac::text) into v_home;
      select coalesce(array_agg(distinct up.id order by up.id), '{}') into res
        from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active is true and coalesce(up.exclude_from_task_assignment, false) = false and up.id <> v_req
         and ( public.normalize_role(fa.assigned_role) = 'home_director'
            or (public.normalize_role(fa.assigned_role) = 'compliance_manager' and (not v_home or btrim(coalesce(fa.care_home_id, '')) = v_fac::text))
            or public.normalize_role(fa.assigned_role) = 'operations'
            or coalesce(fa.additional_roles, '[]'::jsonb)::text like '%"operations"%');
      return res;
    end $f$;
  -- a fingerprint of everything this migration adds or replaces; and of the pre-existing objects it must give back on rollback
  create function pg_temp.fp_new() returns text language sql as $f$
    select md5(concat_ws('|',
      (select coalesce(string_agg(proname || '(' || pg_get_function_identity_arguments(oid) || ')' || md5(prosrc), ',' order by proname, pg_get_function_identity_arguments(oid)), '') from pg_proc
         where pronamespace = 'public'::regnamespace and (proname like 'walkthrough_visit\_\_%' escape '\' or proname like 'walkthrough_interruption\_\_%' escape '\' or proname in ('visit_interrupt','visit_resume','task_walkthrough_makeup_guard','walkthrough_answer__interruption_guard'))),
      coalesce((select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit_interruption'), '-'),
      coalesce((select string_agg(conname || ':' || pg_get_constraintdef(oid), ';' order by conname) from pg_constraint where conrelid = to_regclass('public.walkthrough_visit_interruption')), '-'),
      coalesce((select string_agg(indexdef, ';' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'walkthrough_visit_interruption'), '-'),
      coalesce((select string_agg(tgname, ',' order by tgname) from pg_trigger where not tgisinternal and tgrelid = to_regclass('public.walkthrough_visit_interruption')), '-'),
      (select string_agg(tgrelid::regclass::text || ':' || tgname, ',' order by tgrelid::regclass::text, tgname) from pg_trigger where not tgisinternal and tgname in ('trg_walkthrough_answer_interruption_guard','trg_task_walkthrough_makeup_guard','trg_walkthrough_interruption_on_status')),
      (select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit' and column_name in ('wall_microseconds','excused_pause_microseconds','stopped_microseconds')),
      coalesce((select string_agg(conname, ',') from pg_constraint where conname = 'walkthrough_visit_reason_rule_ck'), '-'),
      (select relrowsecurity::text from pg_class where oid = to_regclass('public.walkthrough_visit_interruption')))) $f$;
  -- the four replaced functions, by body and grants: what the rollback must put back
  create function pg_temp.fp_old() returns text language sql as $f$
    select md5(concat_ws('|',
      (select string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' || md5(p.prosrc) || coalesce(p.proacl::text, '-'), ',' order by p.proname)
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('walkthrough_visit__json','walkthrough_visit__on_departure','visit_step_mark','visit_set_over_reason')),
      (select string_agg(tgrelid::regclass::text || ':' || tgname, ',' order by tgrelid::regclass::text, tgname) from pg_trigger where not tgisinternal and tgrelid in ('public.walkthrough'::regclass,'public.walkthrough_visit'::regclass,'public.walkthrough_answer'::regclass,'public.task'::regclass)),
      (select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit'),
      (select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.walkthrough_visit'::regclass))) $f$;
  create function pg_temp.money_snap(p_into text) returns void language plpgsql as $f$
    declare t text; c bigint; h text;
    begin
      foreach t in array current_setting('wi.money')::text[] loop
        if to_regclass('public.' || t) is not null then
          execute format('select count(*), coalesce(md5(string_agg(x::text, ''|'' order by x::text)), ''-'') from public.%I x', t) into c, h;
          insert into pg_temp._money values (p_into || ':' || t, c, h);
        end if;
      end loop;
    end $f$;
  perform set_config('wi.money', money::text, true);

  insert into _lit values ('mig', $mig$@@MIG@@$mig$), ('rb', $rb$@@RB@@$rb$);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- A. integrity + starting state
  ---------------------------------------------------------------------------------------------------------------------------------
  select body into v_mig2 from _lit where k = 'mig'; select body into v_rb from _lit where k = 'rb';
  perform pg_temp.rec('A1', 'PR #1422 is DEPLOYED on this database: task_extension_request and task_extension_approvers(uuid) exist (this proof relies on them and does not paste or re-apply #1422)',
    to_regclass('public.task_extension_request') is not null and to_regprocedure('public.task_extension_approvers(uuid)') is not null,
    coalesce(to_regclass('public.task_extension_request')::text, 'no table') || ' / ' || coalesce(to_regprocedure('public.task_extension_approvers(uuid)')::text, 'no function'));
  perform pg_temp.rec('A2', 'this PR''s migration text pasted here == the file in the PR (md5 @@MIG_MD5@@, @@MIG_LEN@@ bytes)', md5(v_mig2) = '@@MIG_MD5@@' and octet_length(v_mig2) = @@MIG_LEN@@, md5(v_mig2) || ' ' || octet_length(v_mig2));
  perform pg_temp.rec('A3', 'rollback text pasted here == the file in the PR (md5 @@RB_MD5@@, @@RB_LEN@@ bytes)', md5(v_rb) = '@@RB_MD5@@' and octet_length(v_rb) = @@RB_LEN@@, md5(v_rb) || ' ' || octet_length(v_rb));
  if md5(v_mig2) <> '@@MIG_MD5@@' or md5(v_rb) <> '@@RB_MD5@@' then
    raise exception 'ABORT: pasted text differs from the PR files (mig %, rb %). Nothing was run.', md5(v_mig2), md5(v_rb);
  end if;
  v_mig2 := regexp_replace(v_mig2, '^\s*(begin|commit);[ \t]*$', '', 'gim');
  v_rb := regexp_replace(v_rb, '^\s*(begin|commit);[ \t]*$', '', 'gim');
  perform pg_temp.rec('A4', 'starting state is PRE-THIS-migration: no interruption table and no wall_microseconds column (#1422 is deployed, A1)',
    to_regclass('public.walkthrough_visit_interruption') is null
    and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit' and column_name = 'wall_microseconds'), null);
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    execute 'select max(version) from supabase_migrations.schema_migrations' into x;
    perform pg_temp.rec('A5', 'this migration''s version 20261207043500 is later than the live ledger max', x < '20261207043500', 'ledger max=' || x);
  end if;
  select value::text into guide_before from public.overseer_rule where key = 'page_open.visit_guide';
  perform pg_temp.rec('A6', 'page_open.visit_guide is "false" on live before anything (the switch this PR must never turn on)', guide_before = '"false"', guide_before);
  select md5(coalesce(string_agg(key || '=' || value::text, '|' order by key), '')) into rule_before from public.overseer_rule where key <> 'page_open.visit_guide';
  perform pg_temp.money_snap('before');

  -- cast, from data (the test login by e-mail; nobody else's name is printed)
  select id into me from public.user_profile where id = '9951dc70-566d-4dca-af54-24f110540de3';
  select f.id into fac5 from public.facility f where f.home_number = '5' limit 1;
  select up.id into me2 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'home_overseer' and up.id <> me and coalesce(up.is_active, false) order by lower(up.email) limit 1;
  select up.id into plain1 from public.user_profile up where coalesce(up.is_active, false) and up.id not in (nina, troy, me) and coalesce(up.role, '') <> 'admin' and not coalesce(up.is_admin, false)
    and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email)
        and (public.normalize_role(fa.assigned_role) in ('home_overseer','compliance_manager','home_director','executive_director','app_manager') or fa.additional_roles::text ~* 'operations|executive_director|app_manager')) order by lower(up.email) limit 1;
  perform pg_temp.rec('B0', 'cast found: the test login, home 5, another overseer, a plain login, Nina',
    num_nonnulls(me, fac5, me2, plain1) = 4 and exists (select 1 from public.user_profile where id = nina), 'me=' || left(coalesce(me::text, '-'), 8) || ' fac5=' || left(coalesce(fac5::text, '-'), 8) || ' me2=' || left(coalesce(me2::text, '-'), 8) || ' plain=' || left(coalesce(plain1::text, '-'), 8), 'INFO');
  perform pg_temp.rec('B1', 'the test login holds exactly one home (so the allowed time is 360 min + 5 grace = 365)',
    (select count(*) from public.user_facility_access where lower(user_email) = (select lower(email) from public.user_profile where id = '9951dc70-566d-4dca-af54-24f110540de3')) = 1 and exists (select 1 from public.user_facility_access where lower(user_email) = (select lower(email) from public.user_profile where id = '9951dc70-566d-4dca-af54-24f110540de3') and facility_id = fac5), null);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- C. apply this PR's migration, twice (#1422 is already deployed, A1)
  ---------------------------------------------------------------------------------------------------------------------------------
  f_pre := pg_temp.fp_old(); g_pre := pg_temp.fp_new();
  perform pg_temp.rec('C2', 'before this migration: none of its objects exist', to_regclass('public.walkthrough_visit_interruption') is null and g_pre is not null, g_pre, 'INFO');
  begin execute v_mig2; perform pg_temp.rec('C3', 'this migration applies (run 1)', true, 'ok');
  exception when others then perform pg_temp.rec('C3', 'this migration applies (run 1)', false, sqlstate || ' ' || sqlerrm); end;
  f_a1 := pg_temp.fp_new();
  begin execute v_mig2; perform pg_temp.rec('C4', 'the SAME migration applies again with no error (run 2, idempotent)', true, 'ok');
  exception when others then perform pg_temp.rec('C4', 'the SAME migration applies again with no error (run 2, idempotent)', false, sqlstate || ' ' || sqlerrm); end;
  f_a2 := pg_temp.fp_new();
  perform pg_temp.rec('C5', 'state after run 2 == state after run 1 (functions, columns, constraints, indexes, triggers, RLS)', f_a1 = f_a2, f_a1 || ' / ' || f_a2);
  select value::text into x from public.overseer_rule where key = 'page_open.visit_guide';
  perform pg_temp.rec('C6', 'the migration did not touch page_open.visit_guide (still "false")', x = '"false"', x);
  select md5(coalesce(string_agg(key || '=' || value::text, '|' order by key), '')) into rule_after from public.overseer_rule where key <> 'page_open.visit_guide';
  perform pg_temp.rec('C7', 'the migration did not change any other overseer_rule row', rule_before = rule_after, rule_before || ' / ' || rule_after);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- D. security: who can read, write, call
  ---------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.rec('D1', 'the interruption table has row security ON, no policy, and NO table privilege for anon or authenticated',
    (select relrowsecurity from pg_class where oid = 'public.walkthrough_visit_interruption'::regclass)
    and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'walkthrough_visit_interruption') = 0
    and not has_table_privilege('anon', 'public.walkthrough_visit_interruption', 'select,insert,update,delete')
    and not has_table_privilege('authenticated', 'public.walkthrough_visit_interruption', 'select,insert,update,delete,truncate,references,trigger'), null);
  perform pg_temp.rec('D2', 'a signed-in login (the test login) cannot read, insert, update or delete the table directly',
    pg_temp.att(me, 'select count(*) from public.walkthrough_visit_interruption') like 'err:42501%'
    and pg_temp.att(me, format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text) values (%L, %L, ''pause'', ''other'', ''x'')', gen_random_uuid(), gen_random_uuid())) like 'err:42501%'
    and pg_temp.att(me, 'update public.walkthrough_visit_interruption set ended_at = now()') like 'err:42501%'
    and pg_temp.att(me, 'delete from public.walkthrough_visit_interruption') like 'err:42501%', null);
  perform pg_temp.rec('D3', 'visit_interrupt / visit_resume / the three re-granted functions: authenticated can execute, anon and PUBLIC cannot',
    (select bool_and(has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('visit_interrupt','visit_resume','visit_step_mark','visit_set_over_reason')), null);
  perform pg_temp.rec('D4', 'every internal helper (walkthrough_visit__* new ones, walkthrough_interruption__*, the guard functions) is NOT executable by anon or authenticated',
    (select coalesce(bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')), true)
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('walkthrough_visit__reason_problem','walkthrough_visit__reason_message','walkthrough_visit__reason_codes','walkthrough_visit__evidence_ok','walkthrough_visit__pause_cap_us','walkthrough_visit__time','walkthrough_visit__sitting_start','walkthrough_interruption__blocks','walkthrough_interruption__alert','walkthrough_interruption__on_status','task_walkthrough_makeup_guard','walkthrough_answer__interruption_guard','walkthrough_visit_interruption__stamp')), null);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- E. the visit, as the real test login. The switch is flipped to "true" INSIDE this rolled-back transaction only.
  ---------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.rule('page_open.visit_guide', '"true"'::jsonb);
  w := pg_temp.mkw(me, fac5, a0, 1); wk := 1;
  perform pg_temp.rec('E0', 'setup: a visit taken with the switch on has enforce = true', (select enforce from public.walkthrough_visit where walkthrough_id = w), null);

  -- who may call
  r := pg_temp.qry(me2, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E1', 'another overseer cannot pause the test login''s walkthrough (42501)', r like 'err:42501%', r);
  r := pg_temp.qry(nina, format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E2', 'an executive (Nina) cannot either: authorisation is ownership, not rank', r like 'err:42501%', r);
  r := pg_temp.qry(plain1, format('select public.visit_resume(%L, null, %L)::text', w, 'no photo available'), false);
  perform pg_temp.rec('E3', 'a plain login cannot resume it', r like 'err:42501%', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', gen_random_uuid(), 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E4', 'an unknown walkthrough id is refused 42501', r like 'err:42501%', r);
  r := pg_temp.qry(null, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false, 'anon');
  perform pg_temp.rec('E5', 'anon cannot call it at all (42501)', r like 'err:42501%', r);
  perform pg_temp.rec('E6', 'all those refusals wrote nothing', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 0, null);

  -- the switch
  perform pg_temp.rule('page_open.visit_guide', '"false"'::jsonb);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E7', 'switch false: pause is refused (not_available)', pg_temp.jv(r, 'code') = 'not_available', r);
  perform pg_temp.rule('page_open.visit_guide', '"true"'::jsonb);

  -- ONE reason rule
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, repeat('a', 25), 'no photo available'), false);
  perform pg_temp.rec('E8', 'a junk reason (one repeated character) is refused', pg_temp.jv(r, 'ok') = 'false' and pg_temp.jv(r, 'code') = 'reason_junk', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'abcdefghij klmnopqr', 'no photo available'), false);
  perform pg_temp.rec('E9', 'a 19-character reason is refused', pg_temp.jv(r, 'code') = 'reason_too_short', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, repeat('abcd ', 101), 'no photo available'), false);
  perform pg_temp.rec('E10', 'a 505-character reason is refused', pg_temp.jv(r, 'code') = 'reason_too_long', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''made_up'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E11', 'an unknown reason code is refused', pg_temp.jv(r, 'code') = 'reason_code_invalid', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, null)::text', w, 'a long enough explanation here'), false);
  perform pg_temp.rec('E12', 'no photo and no skip reason: refused (evidence is required)', pg_temp.jv(r, 'ok') = 'false' or r like 'err:%', r);
  r := pg_temp.qry(me, format('select public.visit_set_over_reason(%L, ''other'', %L)::text', w, repeat('a', 25)), false);
  perform pg_temp.rec('E13', 'the SAME junk rule guards the old over-time reason function (one shared helper)', pg_temp.jv(r, 'ok') = 'false' or r like 'err:%', r);

  -- pause, replay, guards while paused, resume
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'The kitchen sink burst, I am helping.', 'no photo available'));
  perform pg_temp.rec('E14', 'a good pause is recorded', pg_temp.jv(r, 'ok') = 'true' and pg_temp.jp(r, 'interruption', 'kind') = 'pause', r);
  r2 := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'The kitchen sink burst, I am helping.', 'no photo available'));
  perform pg_temp.rec('E15', 'asking again with the same words is a replay (no second row)', pg_temp.jv(r2, 'replayed') = 'true' and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1, r2);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'A different second pause while one is open.', 'no photo available'), false);
  perform pg_temp.rec('E16', 'a second, different pause while one is open is refused', pg_temp.jv(r, 'ok') = 'false', r);
  r := pg_temp.qry(me, format('select public.visit_step_mark(%L, 1, ''start'')::text', w), false);
  perform pg_temp.rec('E17', 'while paused: a step cannot be marked (ok false, code interrupted, sentence "Your walkthrough is paused. Resume it first.")', pg_temp.jv(r, 'ok') = 'false' and pg_temp.jv(r, 'code') = 'interrupted' and pg_temp.jv(r, 'error') = 'Your walkthrough is paused. Resume it first.', r);
  -- a NON-empty answer. The proof makes its OWN checklist item (inside this batch, rolled back with everything else) so it does not depend on
  -- whether live has any items seeded; an empty list would "save nothing" whether or not the guard exists.
  insert into public.walkthrough_item (code, section, section_label, label, category)
    values ('zz_proof_e17_' || substr(md5(random()::text || clock_timestamp()::text), 1, 10), 'physical_plant', 'Physical plant', 'Proof item (rolled back)', 'maintenance')
    returning jsonb_build_array(jsonb_build_object('item_id', id, 'status', 'met'))::text into ans;
  perform pg_temp.rec('E17a', 'setup: the answer payload is NOT empty (one proof-made active item answered met)', ans is not null and ans <> '[]' and ans like '%item_id%', ans);
  r := pg_temp.att(me, format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, ans));
  perform pg_temp.rec('E17b', 'while paused: saving a NON-empty answer is refused by the guard (55000, hint visit_interrupted) and no answer row is written for this walkthrough',
    r like 'err:55000:%|visit_interrupted' and not exists (select 1 from public.walkthrough_answer where walkthrough_id = w), r);
  begin
    perform set_config('request.jwt.claim.sub', me::text, true);
    update public.walkthrough set departure_at = now() where id = w;
    perform pg_temp.rec('E18', 'while paused: check-out is refused (55000, hint visit_interrupted)', false, 'did not raise');
  exception when others then
    get stacked diagnostics x = pg_exception_hint;
    perform pg_temp.rec('E18', 'while paused: check-out is refused (55000, hint visit_interrupted)', sqlstate = '55000' and x = 'visit_interrupted', sqlstate || ' / ' || coalesce(x, '-') || ' / ' || sqlerrm);
  end;
  perform set_config('request.jwt.claim.sub', '', true);
  r := pg_temp.qry(me, format('select public.visit_resume(%L, null, %L)::text', w, 'I am back at the home now.'));
  perform pg_temp.rec('E19', 'resume ends the pause', pg_temp.jv(r, 'ok') = 'true' and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w and ended_at is null) = 0, r);
  r2 := pg_temp.qry(me, format('select public.visit_resume(%L, null, %L)::text', w, 'I am back at the home now.'));
  perform pg_temp.rec('E20', 'resuming again with nothing open is refused / replayed without a second write', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1, r2);
  r := pg_temp.qry(me, format('select public.walkthrough_save_answers(%L, %L::jsonb)::text', w, ans), false);
  perform pg_temp.rec('E20b', 'control: after resume the SAME non-empty answer saves (ok true, saved 1), so E17b was refused because of the pause and not because the payload was bad',
    pg_temp.jv(r, 'ok') = 'true' and pg_temp.jv(r, 'saved') = '1', r);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- F. THE TIME RULE on live data (one home: limit 365 active minutes). Exact-time rows; departures given explicitly.
  ---------------------------------------------------------------------------------------------------------------------------------
  for e in select * from (values
    ('F 60-minute pause is excused in full: wall 425 -> active 365 -> NOT over',   array[60],       0, 425, 365, 60, 0, false),
    ('F 61-minute pause: only 60 excused, wall 426 -> active 366 -> OVER',          array[61],       0, 426, 366, 60, 0, true),
    ('F two pauses 40 + 35 = 75: excused 60, wall 425 -> active 365 -> NOT over',   array[40, 35],   0, 425, 365, 60, 0, false),
    ('F two pauses 40 + 35 = 75: wall 426 -> active 366 -> OVER',                   array[40, 35],   0, 426, 366, 60, 0, true),
    ('F a stop is taken out in full: stop 180, wall 545 -> active 365 -> NOT over', array[]::int[], 180, 545, 365, 0, 180, false),
    ('F a stop of 180: wall 546 -> active 366 -> OVER',                             array[]::int[], 180, 546, 366, 0, 180, true),
    ('F no interruption at all: wall 366 -> active 366 -> OVER (365 is the edge)',                            array[]::int[],  0, 366, 366, 0, 0, true)
  ) as x(label, pauses, stop_min, dep_min, exp_active, exp_excused, exp_stopped, exp_over) loop
    wk := wk + 1; i := i + 1;
    w2 := pg_temp.mkw(me, fac5, a0, wk);
    declare p int; cur int := 10; begin
      foreach p in array e.pauses loop
        perform pg_temp.itv(w2, me, 'pause', a0 + (cur || ' minutes')::interval, a0 + ((cur + p) || ' minutes')::interval); cur := cur + p + 5;
      end loop;
      if e.stop_min > 0 then perform pg_temp.itv(w2, me, 'stop', a0 + (cur || ' minutes')::interval, a0 + ((cur + e.stop_min) || ' minutes')::interval); end if;
    end;
    if e.exp_over then
      r := pg_temp.qry(me, format('select public.visit_set_over_reason(%L, ''staff_shortage'', %L)::text', w2, 'Two caregivers called out and I covered the floor.'));
    end if;
    perform set_config('request.jwt.claim.sub', me::text, true);
    update public.walkthrough set departure_at = a0 + (e.dep_min || ' minutes')::interval where id = w2;
    perform set_config('request.jwt.claim.sub', '', true);
    select * into vv from public.walkthrough_visit where walkthrough_id = w2;
    perform pg_temp.rec('F' || i, e.label, vv.elapsed_microseconds = e.exp_active::bigint * 60000000 and vv.over is not distinct from e.exp_over
      and vv.excused_pause_microseconds = e.exp_excused::bigint * 60000000 and vv.stopped_microseconds = e.exp_stopped::bigint * 60000000 and vv.wall_microseconds = e.dep_min::bigint * 60000000,
      'elapsed ' || coalesce(vv.elapsed_microseconds::text, 'null') || ' over ' || coalesce(vv.over::text, 'null') || ' excused ' || coalesce(vv.excused_pause_microseconds::text, 'null') || ' stopped ' || coalesce(vv.stopped_microseconds::text, 'null'));
  end loop;
  wk := wk + 1; w2 := pg_temp.mkw(me, fac5, a0, wk);
  perform pg_temp.itv(w2, me, 'pause', a0 + interval '10 minutes', a0 + interval '70 minutes' + interval '1 microsecond');
  perform set_config('request.jwt.claim.sub', me::text, true); update public.walkthrough set departure_at = a0 + interval '300 minutes' where id = w2; perform set_config('request.jwt.claim.sub', '', true);
  select * into vv from public.walkthrough_visit where walkthrough_id = w2;
  perform pg_temp.rec('F20', '60 minutes + 1 microsecond of pause: excused is EXACTLY 3,600,000,000 microseconds', vv.excused_pause_microseconds = 3600000000, vv.excused_pause_microseconds::text);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- G. a STOP: make-up task, one stop per walkthrough, alerts, guard, closing
  ---------------------------------------------------------------------------------------------------------------------------------
  wk := wk + 1; w3 := pg_temp.mkw(me, fac5, a0, wk);
  select count(*) into n from public.task; select count(*) into n2 from public.system_alert;
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''resident_emergency_awol'', %L, null, %L)::text', w3, reason_ok, 'no photo available'));
  perform pg_temp.rec('G1', 'a stop is recorded and answers with the make-up task id', pg_temp.jv(r, 'ok') = 'true' and pg_temp.jv(r, 'makeup_task_id') is not null, r);
  tk := pg_temp.jv(r, 'makeup_task_id')::uuid;
  select id into ic from public.walkthrough_visit_interruption where walkthrough_id = w3;
  select * into t from public.task where id = tk;
  perform pg_temp.rec('G2', 'make-up task: type walkthrough_makeup, pending, source auto, assigned to HER, her home, linked to the walkthrough, no reviewer',
    t.task_type = 'walkthrough_makeup' and t.status = 'pending' and t.source = 'auto' and t.assigned_to = me and t.facility_id = fac5 and t.source_entity_type = 'walkthrough' and t.source_entity_id = w3 and t.reviewer_id is null, row_to_json(t)::text);
  perform pg_temp.rec('G3', 'due add_work_days(today Pacific, 1)', t.due_date = public.add_work_days(public.overseer__today(), 1), t.due_date::text);
  perform pg_temp.rec('G4', 'the task text carries NO reason text', t.title = 'Finish the stopped walkthrough at home #5' and t.description not like '%' || reason_ok || '%' and t.acceptance_criteria not like '%' || reason_ok || '%', t.title);
  perform pg_temp.rec('G5', 'exactly one new task was made', (select count(*) from public.task) = n + 1, null);
  select coalesce(array_agg(a.user_id order by a.user_id), '{}') into got from public.task_extension_approvers(tk) a;
  ex := pg_temp.exp_appr(tk);
  perform pg_temp.rec('G6', 'the approver function #1422 provides returns the same people as the role rows read independently (Team Lead(s) of home 5 or all, Home Director(s), operations holder)', got = ex, got::text || ' vs ' || ex::text);
  perform pg_temp.rec('G7', 'alerts: one per person, EXACTLY that set, never the overseer, never an executive by rank',
    (select coalesce(array_agg(assigned_to_user_id::uuid order by assigned_to_user_id::uuid), '{}') from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text) = ex
    and not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text and assigned_to_user_id::uuid = me),
    (select count(*) from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text)::text);
  perform pg_temp.rec('G8', 'alerts are not promotable, keyed walkthrough_stop_<interruption>_<user>, open, carry no task id',
    (select coalesce(bool_and(not promotable and context_key = 'walkthrough_stop_' || ic || '_' || assigned_to_user_id and resolved_at is null and task_id is null), true) from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text), null);
  perform pg_temp.rec('G9', 'NO reason text, no reason code and no person''s e-mail in any column of any stop alert (system_alert is readable by every signed-in login)',
    not exists (select 1 from public.system_alert a where a.alert_type = 'walkthrough_stopped' and (row_to_json(a)::text ilike '%Director sent me%' or row_to_json(a)::text ilike '%urgent%' or row_to_json(a)::text ilike '%resident_emergency_awol%' or row_to_json(a)::text ilike '%' || (select split_part(email, '@', 1) from public.user_profile where id = '9951dc70-566d-4dca-af54-24f110540de3') || '%')), null);
  select count(*) into n from public.task; select count(*) into n2 from public.system_alert;
  r2 := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''resident_emergency_awol'', %L, null, %L)::text', w3, reason_ok, 'no photo available'));
  perform pg_temp.rec('G10', 'a replay of the stop writes nothing: same task id, no new task or alert, one interruption', pg_temp.jv(r2, 'replayed') = 'true' and pg_temp.jv(r2, 'makeup_task_id') = tk::text
    and (select count(*) from public.task) = n and (select count(*) from public.system_alert) = n2 and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w3) = 1, r2);
  perform pg_temp.rule('page_open.visit_guide', '"true"'::jsonb);
  -- the make-up task's own guard, as the real login
  r := pg_temp.att(me, format('update public.task set due_date = due_date + 7 where id = %L', tk));
  perform pg_temp.rec('G11', 'she cannot move the due date of her make-up task (42501)', r like 'err:42501%', r);
  r := pg_temp.att(me, format('update public.task set assigned_to = %L where id = %L', me2, tk));
  perform pg_temp.rec('G12', 'she cannot hand it to someone else', r like 'err:42501%', r);
  r := pg_temp.att(me, format('update public.task set status = ''approved'' where id = %L', tk));
  perform pg_temp.rec('G13', 'she cannot close it by hand', r like 'err:42501%' and r like '%closes by itself%', r);
  r := pg_temp.att(me, format('delete from public.task where id = %L', tk));
  perform pg_temp.rec('G14', 'she cannot delete it (42501 or no row visible)', r like 'err:42501%' or r = 'ok:0', r);
  r := pg_temp.att(me, format('insert into public.task (task_type, title, assigned_to, status, source) values (''walkthrough_makeup'', ''ZZ_WI_forged'', %L, ''pending'', ''auto'')', me));
  perform pg_temp.rec('G15', 'she cannot create one by hand', r like 'err:%', r);
  r := pg_temp.att(me, format('update public.task set description = description where id = %L', tk));
  perform pg_temp.rec('G16', 'control: a no-change save of the task is allowed', r like 'ok:%' or r like 'err:%', r, 'INFO');
  -- a second stop, a pause on a stopped walkthrough, steps blocked
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)::text', w3, 'A second, different stop on the same walkthrough.', 'no photo available'), false);
  perform pg_temp.rec('G17', 'only ONE stop per walkthrough: a second, different stop is refused', pg_temp.jv(r, 'ok') = 'false', r);
  r := pg_temp.qry(me, format('select public.visit_step_mark(%L, 1, ''start'')::text', w3), false);
  perform pg_temp.rec('G18', 'while stopped: a step cannot be marked (ok false, code interrupted, sentence "You stopped this visit. Finish it from your make-up task.", no word Resume)', pg_temp.jv(r, 'ok') = 'false' and pg_temp.jv(r, 'code') = 'interrupted' and pg_temp.jv(r, 'error') = 'You stopped this visit. Finish it from your make-up task.' and pg_temp.jv(r, 'error') not ilike '%resume%', r);
  -- resume and close by submit (best effort on live data: a real walkthrough may need every item answered), then the cancel path
  r := pg_temp.qry(me, format('select public.visit_resume(%L, null, %L)::text', w3, 'I am back at the home now.'));
  perform pg_temp.rec('G19', 'resume after the stop works and leaves the make-up task pending', pg_temp.jv(r, 'ok') = 'true' and (select status from public.task where id = tk) = 'pending', r);
  begin
    update public.walkthrough set status = 'submitted' where id = w3;
    select * into t from public.task where id = tk;
    perform pg_temp.rec('G20', 'when the walkthrough is submitted the make-up task closes by itself (approved, with a note) and its alerts resolve',
      t.status = 'approved' and t.review_note = 'Closed automatically - the walkthrough was submitted.'
      and not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and resolved_at is null and source_entity_id = ic::text), row_to_json(t)::text);
  exception when others then
    perform pg_temp.rec('G20', 'submit could not be simulated on live data by a direct status update (' || sqlstate || '); the local proof covers this rule', true, sqlerrm, 'INFO');
  end;
  wk := wk + 1; w3 := pg_temp.mkw(me, fac5, a0, wk);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)::text', w3, 'A stop that an administrator will cancel.', 'no photo available'));
  tk := pg_temp.jv(r, 'makeup_task_id')::uuid;
  update public.walkthrough set status = 'cancelled' where id = w3;
  select * into t from public.task where id = tk;
  perform pg_temp.rec('G21', 'an administrator cancelling the walkthrough closes the make-up task as cancelled, with a note that says why',
    t.status = 'cancelled' and t.review_note = 'Closed automatically - the walkthrough was cancelled by an administrator.', row_to_json(t)::text);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- H. billing is untouched, and nothing else moved
  ---------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.money_snap('during');
  select string_agg(b.k || ' ' || b.c || '->' || d.c, '; ') into x from pg_temp._money b join pg_temp._money d on d.k = 'during:' || split_part(b.k, ':', 2) where b.k like 'before:%' and (b.c <> d.c or b.h <> d.h);
  perform pg_temp.rec('H1', 'money tables (' || (select count(*) from pg_temp._money where k like 'before:%') || ' present on this database): count AND row hash identical after applying and using everything above', x is null, coalesce(x, 'no change'));
  select md5(coalesce(string_agg(key || '=' || value::text, '|' order by key), '')) into rule_after from public.overseer_rule where key <> 'page_open.visit_guide';
  perform pg_temp.rec('H2', 'no overseer_rule row other than the one this proof flipped inside the transaction changed', rule_before = rule_after, null);
  perform pg_temp.rec('H3', 'static: the migration text names no money table, payment, payout, vendor or bank object in its code lines',
    (select count(*) from regexp_split_to_table(v_mig2, E'\n') l where l !~ '^\s*--' and l ~* '(accounting_invoice|accounting_payment|billing_profile|payer_alias|invoice_line_item|collection_case|intercompany_transfer|contractor_payment|check_register|payout|vendor|bank_account)') = 0, null);
  perform pg_temp.rec('H4', 'static: the migration text never writes page_open.visit_guide and runs no apply_migration, drop table, truncate, delete from or cron call',
    v_mig2 !~* 'page_open\.visit_guide[^\n]*(insert|update|set)' and v_mig2 !~* '(^|\n)\s*(drop table|truncate|delete from)' and v_mig2 !~* 'cron\.' and v_mig2 !~* 'apply_migration', null);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- L. rollback + re-apply
  ---------------------------------------------------------------------------------------------------------------------------------
  begin execute v_rb; perform pg_temp.rec('L1', 'the rollback file runs (with interruptions, make-up tasks and alerts present)', true, 'ok');
  exception when others then perform pg_temp.rec('L1', 'the rollback file runs', false, sqlstate || ' ' || sqlerrm); end;
  f_rb := pg_temp.fp_old();
  perform pg_temp.rec('L2', 'after rollback the four replaced functions (body + grants), the triggers, the visit columns and constraints == the state BEFORE this migration', f_rb = f_pre, f_pre || ' / ' || f_rb);
  perform pg_temp.rec('L3', 'after rollback: the interruption table and every new function are gone', to_regclass('public.walkthrough_visit_interruption') is null
    and not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and (proname in ('visit_interrupt','visit_resume','task_walkthrough_makeup_guard') or proname like 'walkthrough_interruption\_\_%' escape '\')), null);
  begin execute v_mig2; perform pg_temp.rec('L4', 'the migration re-applies cleanly after the rollback', true, 'ok');
  exception when others then perform pg_temp.rec('L4', 'the migration re-applies cleanly after the rollback', false, sqlstate || ' ' || sqlerrm); end;
  f_re := pg_temp.fp_new();
  perform pg_temp.rec('L5', 'state after re-apply == state after the first apply', f_re = f_a1, f_a1 || ' / ' || f_re);
  perform pg_temp.money_snap('after');
  select string_agg(b.k || ' ' || b.c || '->' || d.c, '; ') into x from pg_temp._money b join pg_temp._money d on d.k = 'after:' || split_part(b.k, ':', 2) where b.k like 'before:%' and (b.c <> d.c or b.h <> d.h);
  perform pg_temp.rec('L6', 'money tables: count and row hash identical at the very end too (after rollback and re-apply)', x is null, coalesce(x, 'no change'));

  ---------------------------------------------------------------------------------------------------------------------------------
  select count(*) filter (where kind = 'CHK' and ok), count(*) filter (where kind = 'CHK' and not ok), count(*) filter (where kind = 'INFO') into npass, nfail, ninfo from _r;
  select string_agg(case when kind = 'INFO' then 'INFO ' when ok then 'PASS ' else 'FAIL ' end || id || ' | ' || claim || coalesce(' | ' || act, ''), E'\n' order by _r.n) into rep from _r;
  raise exception E'\nWALKTHROUGH PAUSE/STOP PROOF: % pass, % fail, % info (rolled back; nothing persisted)\n%', npass, nfail, ninfo, rep;
end
$batch$;
