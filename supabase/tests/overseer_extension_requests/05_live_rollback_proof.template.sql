-- PR #1422 proof (rule: a date within 7 days uses her one free extension, applies at once + heads-up; any other request needs approval and does not use it up). TEMPLATE: assemble_proof.sh fills the
-- marker words (migration text, rollback text, their md5 and byte counts) and writes the batch. ONE statement (a DO block) that ALWAYS
-- ends in RAISE EXCEPTION, so nothing persists. It applies the migration text (md5-gated), runs every check as real roles (SET LOCAL ROLE +
-- jwt claims), applies the migration twice, runs the rollback file, re-applies, and reports one line per check in the error message.
-- Fixture flips (a role row, an exclusion) happen only inside sub-blocks that are undone; the whole thing is rolled back anyway.
do $batch$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  nina uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  ovs1 uuid; ovs2 uuid; tl_a uuid; tl_b uuid; hd uuid; exec2 uuid; plain1 uuid; plain2 uuid; excl_u uuid; inact_u uuid; fac uuid;
  v_mig text; v_rb text;
  f0 text; fa1 text; fa2 text; frb text; fre text;
  r text; r2 text; r3 text; n int; n2 int; rid uuid; rid2 uuid; apr uuid; apr2 uuid; rep text := ''; npass int; nfail int; ninfo int;
  jr jsonb; ex uuid[]; got uuid[]; t record; x text; mark text := 'ZQXMARK';
  rs text; c1 text; c2 text; c3 text; c4 text; c5 text; c6 text; c7 text; c8 text; c9 text; c10 text; in_dec boolean;
  s1 text; s2 text; s3 text; n_appr int; n_dec int; owner_alert boolean;
begin
  create temp table _r (n serial, id text, kind text, ok boolean, claim text, act text) on commit drop;
  create temp table _ids (label text primary key, id uuid) on commit drop;
  create temp table _base (k text primary key, v text) on commit drop;
  create temp table _lit (k text primary key, body text) on commit drop;
  rs := mark || ' the vendor cannot deliver the part until later';

  create function pg_temp.rec(p_id text, p_claim text, p_ok boolean, p_act text default null, p_kind text default 'CHK') returns void language sql as $f$
    insert into pg_temp._r (id, kind, ok, claim, act) values (p_id, p_kind, coalesce(p_ok, false), p_claim, left(p_act, 300)) $f$;
  create function pg_temp.tid(p_label text) returns uuid language sql as $f$ select id from pg_temp._ids where label = p_label $f$;
  create function pg_temp.tv(p_label text, p_col text) returns text language plpgsql as $f$
    declare v text; begin execute format('select %I::text from public.task where id = %L', p_col, pg_temp.tid(p_label)) into v; return v; end $f$;
  create function pg_temp.ev(p_label text, p_event text) returns int language sql as $f$
    select count(*)::int from public.task_event where task_id = pg_temp.tid(p_label) and event = p_event $f$;
  create function pg_temp.reqs(p_label text, p_status text default null) returns int language plpgsql as $f$
    declare v int; begin execute format('select count(*) from public.task_extension_request where task_id = %L and (%L is null or status = %L)', pg_temp.tid(p_label), p_status, p_status) into v; return v; end $f$;
  create function pg_temp.att(p_uid uuid, p_sql text, p_keep boolean default false, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare res text; n bigint;
    begin
      perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      execute format('set local role %I', p_role);
      begin
        execute p_sql; get diagnostics n = row_count; res := 'ok:' || n;
        if not p_keep then raise exception '__undo__' using errcode = 'P0999'; end if;
      exception when others then
        if sqlstate <> 'P0999' then res := 'err:' || sqlstate || ':' || sqlerrm; end if;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
      return res;
    end $f$;
  create function pg_temp.qry(p_uid uuid, p_sql text, p_keep boolean default false, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare res text; v text;
    begin
      perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      execute format('set local role %I', p_role);
      begin
        execute p_sql into v; res := 'ok:' || coalesce(v, 'null');
        if not p_keep then raise exception '__undo__' using errcode = 'P0999'; end if;
      exception when others then
        if sqlstate <> 'P0999' then res := 'err:' || sqlstate || ':' || sqlerrm; end if;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
      return res;
    end $f$;
  -- submit / decide through the real RPCs as a real login. keep = true makes the change stay (inside the one rolled-back batch).
  create function pg_temp.sub(p_uid uuid, p_label text, p_date date, p_reason text, p_keep boolean default true) returns text language sql as $f$
    select pg_temp.qry(p_uid, format('select public.task_extension_submit(%L, %L, %L)::text', pg_temp.tid(p_label), p_date, p_reason), p_keep) $f$;
  create function pg_temp.dec(p_uid uuid, p_req text, p_decision text, p_note text default null, p_keep boolean default true) returns text language sql as $f$
    select pg_temp.qry(p_uid, format('select public.task_extension_decide(%L, %L, %L)::text', p_req, p_decision, p_note), p_keep) $f$;
  create function pg_temp.jv(p_res text, p_key text) returns text language sql as $f$ select case when p_res like 'ok:{%' then (substr(p_res, 4)::jsonb) ->> p_key end $f$;
  create function pg_temp.mk(p_label text, p_type text, p_assignee uuid, p_status text, p_due date, p_fac uuid default null, p_by uuid default '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0') returns uuid language plpgsql as $f$
    declare v uuid;
    begin
      insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, status, facility_id)
      values (p_type, 'ZZ_PR1422_' || p_label, 'proof fixture', 'proof fixture', p_due, p_assignee, p_by, p_status, p_fac)
      returning id into v;
      insert into pg_temp._ids values (p_label, v);
      return v;
    end $f$;
  -- recipients, computed a second way (not by calling the migration's functions): who the heads-up and the approval alerts SHOULD reach.
  create function pg_temp.exp_appr(p_task uuid, p_execs boolean default false) returns uuid[] language plpgsql as $f$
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
            or coalesce(fa.additional_roles, '[]'::jsonb)::text like '%"operations"%'
            or (p_execs and public.normalize_role(fa.assigned_role) in ('executive_director', 'app_manager')));
      return res;
    end $f$;
  create function pg_temp.alerts_for(p_req text, p_type text, p_open boolean default false) returns uuid[] language sql as $f$
    select coalesce(array_agg(a.assigned_to_user_id::uuid order by a.assigned_to_user_id::uuid), '{}') from public.system_alert a
     where a.source_entity_type = 'task_extension_request' and a.source_entity_id = p_req and a.alert_type = p_type and (not p_open or a.resolved_at is null) $f$;
  create function pg_temp.fp() returns text language sql as $f$
    select md5(concat_ws('|',
      (select string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' order by attnum) from pg_attribute where attrelid = 'public.task'::regclass and attnum > 0 and not attisdropped),
      (select string_agg(conname || ':' || pg_get_constraintdef(oid), ';' order by conname) from pg_constraint where conrelid = 'public.task'::regclass),
      pg_get_viewdef('public.v_task_metrics'::regclass, true),
      (select coalesce(reloptions::text, '') from pg_class where oid = 'public.v_task_metrics'::regclass),
      (select string_agg(tablename || '/' || policyname || '/' || cmd || '/' || roles::text || '/' || coalesce(qual, '') || '/' || coalesce(with_check, ''), ';' order by tablename, policyname)
         from pg_policies where schemaname = 'public' and tablename in ('task', 'task_event')),
      (select string_agg(tgrelid::regclass::text || ':' || tgname || ':' || pg_get_triggerdef(oid), ';' order by tgrelid::regclass::text, tgname)
         from pg_trigger where not tgisinternal and tgrelid in ('public.task'::regclass, 'public.task_event'::regclass)),
      (select string_agg(c.relname || ':' || a.grantee::regrole::text || ':' || a.privilege_type, ',' order by c.relname, a.grantee::regrole::text, a.privilege_type)
         from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid in ('public.task'::regclass, 'public.task_event'::regclass)),
      (select coalesce(string_agg(proname || '(' || pg_get_function_identity_arguments(oid) || ')', ',' order by proname), '') from pg_proc
         where pronamespace = 'public'::regnamespace and (proname like 'task_extension%' or proname in ('can_decide_task_extension', 'task_due_date_guard', 'task_event_append_only', 'task_assignee_is_overseer'))),
      coalesce(to_regclass('public.task_extension_request')::text, '-'))) $f$;

  insert into _lit values ('mig', $mig$@@MIG@@$mig$), ('rb', $rb$@@RB@@$rb$);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- A. integrity + starting state
  ---------------------------------------------------------------------------------------------------------------------------------
  select body into v_mig from _lit where k = 'mig';
  select body into v_rb from _lit where k = 'rb';
  perform pg_temp.rec('A1', 'migration text pasted here == the file in the PR (md5 @@MIG_MD5@@, @@MIG_LEN@@ bytes)',
    md5(v_mig) = '@@MIG_MD5@@' and octet_length(v_mig) = @@MIG_LEN@@, md5(v_mig) || ' ' || octet_length(v_mig));
  perform pg_temp.rec('A2', 'rollback text pasted here == the file in the PR (md5 @@RB_MD5@@, @@RB_LEN@@ bytes)',
    md5(v_rb) = '@@RB_MD5@@' and octet_length(v_rb) = @@RB_LEN@@, md5(v_rb) || ' ' || octet_length(v_rb));
  if md5(v_mig) <> '@@MIG_MD5@@' or md5(v_rb) <> '@@RB_MD5@@' then raise exception 'ABORT: pasted text differs from the PR files (mig %, rb %). Nothing was run.', md5(v_mig), md5(v_rb); end if;
  v_rb := regexp_replace(v_rb, '^\s*(begin|commit);[ \t]*$', '', 'gim');
  perform pg_temp.rec('A3', 'rollback file: only the outer begin; / commit; lines are stripped so it can run inside this one transaction',
    v_rb !~* '^\s*(begin|commit);' and v_rb ~* 'drop table if exists public.task_extension_request', null);
  select count(*)::int into n from information_schema.columns where table_schema = 'public' and table_name = 'task' and column_name = 'original_due_date';
  perform pg_temp.rec('A4', 'starting state is PRE-migration (task.original_due_date absent, request table absent)',
    n = 0 and to_regclass('public.task_extension_request') is null, 'col=' || n);
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    execute 'select max(version) from supabase_migrations.schema_migrations' into x;
    perform pg_temp.rec('A5', 'migration version 20261207002800 is later than the live ledger max', x < '20261207002800', 'ledger max=' || x);
  end if;
  f0 := pg_temp.fp();
  create temp table _pre on commit drop as select task_id, to_jsonb(v) j from public.v_task_metrics v;
  create temp table _precols on commit drop as select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) s, count(*)::int c from information_schema.columns where table_schema = 'public' and table_name = 'v_task_metrics';
  perform pg_temp.rec('A7', 'service_role has BYPASSRLS here (as on Supabase)', (select rolbypassrls from pg_roles where rolname = 'service_role'), (select rolbypassrls::text from pg_roles where rolname = 'service_role'), 'INFO');
  select count(*)::int into n from _pre;
  perform pg_temp.rec('A6', 'snapshot of v_task_metrics taken before the migration', n > 0, 'rows=' || n, 'INFO');

  -- people, by role, from the data (no names printed)
  select up.id into ovs1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'home_overseer' and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false) order by lower(up.email) limit 1;
  select up.id into ovs2 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'home_overseer' and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false) order by lower(up.email) offset 1 limit 1;
  select up.id into tl_a from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'compliance_manager' and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false) order by lower(up.email) limit 1;
  select up.id into tl_b from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'compliance_manager' and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false) order by lower(up.email) offset 1 limit 1;
  select up.id into hd from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'home_director' and coalesce(up.is_active, false) order by lower(up.email) limit 1;
  select up.id into exec2 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'executive_director' and coalesce(up.is_active, false) and up.id not in (nina, troy) order by lower(up.email) limit 1;
  select up.id into plain1 from public.user_profile up where coalesce(up.is_active, false) and up.id not in (nina, troy) and coalesce(up.role, '') <> 'admin' and not coalesce(up.is_admin, false)
    and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and (public.normalize_role(fa.assigned_role) in ('home_overseer','compliance_manager','home_director','executive_director','app_manager')
         or fa.additional_roles::text ~* 'operations|executive_director|app_manager|home_director|compliance_manager')) order by lower(up.email) limit 1;
  select up.id into plain2 from public.user_profile up where coalesce(up.is_active, false) and up.id not in (nina, troy) and coalesce(up.role, '') <> 'admin' and not coalesce(up.is_admin, false)
    and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and (public.normalize_role(fa.assigned_role) in ('home_overseer','compliance_manager','home_director','executive_director','app_manager')
         or fa.additional_roles::text ~* 'operations|executive_director|app_manager|home_director|compliance_manager')) order by lower(up.email) offset 1 limit 1;
  select up.id into excl_u from public.user_profile up where coalesce(up.exclude_from_task_assignment, false) order by lower(up.email) limit 1;
  select up.id into inact_u from public.user_profile up where not coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false) order by lower(up.email) limit 1;
  select id into fac from public.facility order by id limit 1;
  perform pg_temp.rec('B0', 'cast found: 2 overseers, 2 team leads, home director, 2 other execs/owner, 2 plain logins, 1 excluded, 1 inactive, 1 facility',
    num_nonnulls(ovs1, ovs2, tl_a, tl_b, hd, exec2, plain1, plain2, excl_u, inact_u, fac) = 11,
    'ovs=' || left(coalesce(ovs1::text,'-'),8) || '/' || left(coalesce(ovs2::text,'-'),8) || ' tl=' || left(coalesce(tl_a::text,'-'),8) || '/' || left(coalesce(tl_b::text,'-'),8)
    || ' hd=' || left(coalesce(hd::text,'-'),8) || ' exec2=' || left(coalesce(exec2::text,'-'),8) || ' plain=' || left(coalesce(plain1::text,'-'),8) || '/' || left(coalesce(plain2::text,'-'),8)
    || ' excl=' || left(coalesce(excl_u::text,'-'),8) || ' inact=' || left(coalesce(inact_u::text,'-'),8) || ' fac=' || left(coalesce(fac::text,'-'),8), 'INFO');

  -- fixtures (owner role; every title starts ZZ_PR1422_; all rolled back). t_c / t_d are ALSO assigned_by her, which is what let the
  -- hand-off loophole work (she can see and update a task she created).
  perform set_config('app.recurring_task_rpc', 'on', true);
  perform pg_temp.mk('t_a', 'task', ovs1, 'pending', v_today + 3);   perform pg_temp.mk('t_b', 'task', ovs1, 'pending', v_today + 3);
  perform pg_temp.mk('t_c', 'task', ovs1, 'pending', v_today + 3, null, ovs1); perform pg_temp.mk('t_d', 'task', ovs1, 'pending', v_today + 3, null, ovs1);
  perform pg_temp.mk('t_dec', 'task', ovs1, 'pending', v_today + 3); perform pg_temp.mk('t_e', 'task', ovs1, 'pending', v_today - 5);
  perform pg_temp.mk('t_over', 'task', ovs1, 'pending', v_today - 5); perform pg_temp.mk('t_ex', 'task', ovs1, 'pending', v_today + 6);
  perform pg_temp.mk('t_f', 'task', ovs1, 'submitted', v_today + 3); perform pg_temp.mk('t_g', 'task', ovs2, 'pending', v_today + 3);
  perform pg_temp.mk('t_h', 'task', plain1, 'pending', v_today + 3); perform pg_temp.mk('t_null', null, ovs1, 'pending', v_today + 3);
  perform pg_temp.mk('t_w', 'walkthrough_item', ovs1, 'pending', v_today + 1); perform pg_temp.mk('t_m', 'mar_check_item', ovs1, 'pending', v_today + 1);
  perform pg_temp.mk('t_p', 'past_due_timesheets', ovs1, 'pending', v_today + 1); perform pg_temp.mk('t_r', 'recurring_task', ovs1, 'pending', v_today + 1);
  perform pg_temp.mk('t_hm', 'task', ovs1, 'pending', v_today + 5, fac); perform pg_temp.mk('t_ret', 'task', ovs1, 'pending', v_today + 3);
  perform pg_temp.mk('t_close', 'task', ovs1, 'pending', v_today + 3); perform pg_temp.mk('t_move', 'task', ovs1, 'pending', v_today + 3);
  perform pg_temp.mk('t_re', 'task', ovs1, 'pending', v_today + 3); perform pg_temp.mk('t_del', 'task', ovs1, 'pending', v_today + 3);
  perform pg_temp.mk('t_norm', 'task', ovs1, 'pending', v_today + 3); perform pg_temp.mk('t_bulk1', 'task', ovs1, 'pending', v_today + 3);
  perform set_config('app.recurring_task_rpc', 'off', true);
  update public.task set reminder_stage = 'due_soon', last_reminder_at = now() - interval '1 day' where id = pg_temp.tid('t_a');
  insert into public.task_event (task_id, event, detail) values (pg_temp.tid('t_a'), 'created', 'seed'), (pg_temp.tid('t_del'), 'created', 'seed'), (pg_temp.tid('t_del'), 'edited', 'seed2');

  -- BASELINE: what live does TODAY (before the migration). Every attempt is undone.
  insert into _base values
    ('b_own',   pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_a')))),
    ('b_hand',  pg_temp.att(ovs1, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('t_c')))),
    ('b_hand_plain', pg_temp.att(plain1, format('update public.task set assigned_to = %L where id = %L', plain2, pg_temp.tid('t_h')))),
    ('b_pd_ex', pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_p')))),
    ('b_w_ovs', pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_w')))),
    ('b_w_ex',  pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_w')))),
    ('b_m_ovs', pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_m')))),
    ('b_m_ex',  pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_m')))),
    ('b_r_ovs', pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_r')))),
    ('b_r_ex',  pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_r')))),
    ('b_ev_upd', pg_temp.att(ovs1, format('update public.task_event set detail = ''rewritten'' where task_id = %L', pg_temp.tid('t_a')))),
    ('b_ev_del', pg_temp.att(ovs1, format('delete from public.task_event where task_id = %L', pg_temp.tid('t_a'))));
  perform pg_temp.rec('B1', 'BEFORE migration: an overseer CAN move her own task due date through the API (the hole)', (select v from _base where k = 'b_own') = 'ok:1', (select v from _base where k = 'b_own'));
  perform pg_temp.rec('B1b', 'BEFORE migration: an overseer CAN hand her own task (assigned_by her) to someone else (step 1 of the reassign-then-edit loophole)', (select v from _base where k = 'b_hand') = 'ok:1', (select v from _base where k = 'b_hand'), 'INFO');
  perform pg_temp.rec('B2', 'BEFORE migration: an executive can move a past_due_timesheets due date (will be closed)', (select v from _base where k = 'b_pd_ex') = 'ok:1', (select v from _base where k = 'b_pd_ex'), 'INFO');
  perform pg_temp.rec('B3', 'BEFORE migration: walkthrough / MAR / recurring due dates are refused for overseer and executive; text recorded for check D',
    (select count(*) from _base where k in ('b_w_ovs','b_w_ex','b_m_ovs','b_m_ex','b_r_ovs','b_r_ex') and v like 'err:%') = 6,
    (select string_agg(k || '=' || left(v, 90), ' | ' order by k) from _base where k in ('b_w_ovs','b_m_ovs','b_r_ovs')), 'INFO');
  perform pg_temp.rec('B4', 'BEFORE migration: task_event rows can be rewritten and erased by a signed-in login (will be closed)',
    (select v from _base where k = 'b_ev_upd') = 'ok:1' and (select v from _base where k = 'b_ev_del') like 'ok:%', (select v from _base where k = 'b_ev_upd') || ' / ' || (select v from _base where k = 'b_ev_del'), 'INFO');

  ---------------------------------------------------------------------------------------------------------------------------------
  -- C. apply twice
  ---------------------------------------------------------------------------------------------------------------------------------
  begin execute v_mig; perform pg_temp.rec('C1', 'migration applies (run 1)', true, 'ok');
  exception when others then perform pg_temp.rec('C1', 'migration applies (run 1)', false, sqlstate || ' ' || sqlerrm); end;
  fa1 := pg_temp.fp();
  begin execute v_mig; perform pg_temp.rec('C2', 'the SAME migration applies again with no error (run 2, idempotent)', true, 'ok');
  exception when others then perform pg_temp.rec('C2', 'the SAME migration applies again with no error (run 2, idempotent)', false, sqlstate || ' ' || sqlerrm); end;
  fa2 := pg_temp.fp();
  perform pg_temp.rec('C3', 'schema state after run 2 == state after run 1 (columns, constraints, view, policies, triggers, grants, functions)', fa1 = fa2, fa1 || ' / ' || fa2);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- D. direct due-date edits stay refused (earlier checks)
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_norm')));
    perform pg_temp.rec('D1', 'overseer direct UPDATE of her own task due_date is refused 42501 with the "Ask for more time" text', r like 'err:42501:You cannot change the due date of your own task%', r);
    perform pg_temp.rec('D1b', '... and the date did not move, original_due_date still NULL', pg_temp.tv('t_norm', 'due_date') = (v_today + 3)::text and pg_temp.tv('t_norm', 'original_due_date') is null, pg_temp.tv('t_norm', 'due_date'));
    r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where assigned_to = %L', ovs1));
    perform pg_temp.rec('D2', 'bulk UPDATE over every task assigned to her is refused', r like 'err:42501%', r);
    r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5, original_due_date = null where id = %L', pg_temp.tid('t_norm')));
    perform pg_temp.rec('D3', 'she cannot dodge it by also writing original_due_date', r like 'err:42501%', r);
    r := pg_temp.att(ovs1, format('update public.task set original_due_date = %L where id = %L', v_today, pg_temp.tid('t_norm')));
    perform pg_temp.rec('D3b', 'nobody signed in can write original_due_date alone (overseer)', r like 'err:42501:The original due date is recorded by the system%', r);
    r := pg_temp.att(nina, format('update public.task set original_due_date = %L where id = %L', v_today, pg_temp.tid('t_ex')));
    perform pg_temp.rec('D3c', '... nor an executive', r like 'err:42501:The original due date is recorded by the system%', r);
    r := pg_temp.att(ovs1, format('update public.task set task_type = ''walkthrough_item'', due_date = due_date + 5 where id = %L', pg_temp.tid('t_ret')));
    r2 := pg_temp.att(ovs1, format('update public.task set task_type = ''mar_check_item'', due_date = due_date + 5 where id = %L', pg_temp.tid('t_ret')));
    r3 := pg_temp.att(ovs1, format('update public.task set task_type = ''recurring_task'', due_date = due_date + 5 where id = %L', pg_temp.tid('t_ret')));
    perform pg_temp.rec('D4', 'RE-TYPE BYPASS (walkthrough / MAR / recurring in the same UPDATE as the date) refused', r like 'err:%' and r2 like 'err:%' and r3 like 'err:%', r || ' / ' || r2 || ' / ' || r3);
    r := pg_temp.att(ovs1, format('update public.task set task_type = ''past_due_timesheets'', due_date = due_date + 5 where id = %L', pg_temp.tid('t_ret')));
    perform pg_temp.rec('D4d', 'RE-TYPE BYPASS to past_due_timesheets refused, t_ret never moved nor changed type', r like 'err:%' and pg_temp.tv('t_ret', 'due_date') = (v_today + 3)::text and pg_temp.tv('t_ret', 'task_type') = 'task', r);
    -- the SAME error text as before the migration for walkthrough / MAR / recurring (earlier checks)
    perform pg_temp.rec('D5', 'walkthrough / MAR / recurring due-date refusals answer with EXACTLY the pre-migration text (overseer and executive)',
      pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_w'))) = (select v from _base where k = 'b_w_ovs')
      and pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_w'))) = (select v from _base where k = 'b_w_ex')
      and pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_m'))) = (select v from _base where k = 'b_m_ovs')
      and pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_m'))) = (select v from _base where k = 'b_m_ex')
      and pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_r'))) = (select v from _base where k = 'b_r_ovs')
      and pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_r'))) = (select v from _base where k = 'b_r_ex'), null);
    r := pg_temp.att(ovs1, format('update public.task set description = ''note'' where id = %L', pg_temp.tid('t_norm')));
    r2 := pg_temp.att(ovs1, format('update public.task set due_date = due_date where id = %L', pg_temp.tid('t_norm')));
    perform pg_temp.rec('D6', 'control: she can still edit another field of her own task, and re-saving the SAME due date is allowed', r = 'ok:1' and r2 = 'ok:1', r || ' / ' || r2);
    r := pg_temp.att(plain1, format('update public.task set due_date = due_date + 2 where id = %L', pg_temp.tid('t_h')), true);
    perform pg_temp.rec('D7', 'control: a NON-overseer assignee still moves her own due date, nothing stamped', r = 'ok:1' and pg_temp.tv('t_h', 'original_due_date') is null, r);
    r := pg_temp.att(nina, format('update public.task set due_date = due_date + 1 where id = %L', pg_temp.tid('t_ex')), true);
    perform pg_temp.rec('D8', 'an executive editing an overseer''s task still works; the DB stamps original_due_date = the old date once',
      r = 'ok:1' and pg_temp.tv('t_ex', 'original_due_date') = (v_today + 6)::text and pg_temp.tv('t_ex', 'due_date') = (v_today + 7)::text, r || ' orig=' || coalesce(pg_temp.tv('t_ex', 'original_due_date'), 'NULL'));
    r := pg_temp.att(nina, format('update public.task set due_date = due_date + 1 where id = %L', pg_temp.tid('t_ex')), true);
    perform pg_temp.rec('D8b', '... a second edit does not move the stamp', r = 'ok:1' and pg_temp.tv('t_ex', 'original_due_date') = (v_today + 6)::text, pg_temp.tv('t_ex', 'original_due_date'));
    r := pg_temp.att(null, format('update public.task set due_date = due_date + 1 where id = %L', pg_temp.tid('t_norm')), false, 'service_role');
    r2 := pg_temp.att(null, format('update public.task set reminder_stage = ''x'', last_reminder_at = now() where id = %L', pg_temp.tid('t_norm')), false, 'service_role');
    perform pg_temp.rec('D9', 'schedulers (service_role) can still move the date, and the reminder sweep path (reminder_stage only) is unaffected', r = 'ok:1' and r2 = 'ok:1', r || ' / ' || r2);
    r := pg_temp.att(nina, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_p')));
    r2 := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_p')));
    perform pg_temp.rec('D10', 'past_due_timesheets: the due date is refused for an executive and for the overseer it belongs to', r like 'err:42501:The due date of a past-due time report task%' and r2 like 'err:42501:The due date of a past-due time report task%', r || ' / ' || r2);
    r := pg_temp.att(null, format('update public.task set due_date = due_date + 1 where id = %L', pg_temp.tid('t_p')), false, 'service_role');
    r2 := pg_temp.att(null, format('update public.task set status = ''cancelled'', closed_at = now() where id = %L', pg_temp.tid('t_p')), false, 'service_role');
    perform pg_temp.rec('D10c', 'past_due_timesheets: the generator path (service_role) can still set the date and cancel', r = 'ok:1' and r2 = 'ok:1', r || ' / ' || r2);
    r := pg_temp.att(ovs1, format('insert into public.task (title, acceptance_criteria, due_date, assigned_to, assigned_by, original_due_date) values (''ZZ_PR1422_ins'', ''x'', %L, %L, %L, %L)', v_today + 60, ovs1, nina, v_today - 30));
    perform pg_temp.rec('D11', 'RESIDUAL: overseer INSERTs a new task for herself with ANY due date and original_due_date (the guard is BEFORE UPDATE only)', r = 'ok:1', r, 'INFO');
  exception when others then perform pg_temp.rec('D-ERR', 'section D aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- E. the reassign-then-edit loophole, closed in BOTH orders (t_c, t_d are also assigned_by her)
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    -- order 1: hand it away first, then edit the date
    r := pg_temp.att(ovs1, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('t_c')));
    perform pg_temp.rec('E1', 'order 1, step 1: she cannot hand her own task to a colleague 42501', r like 'err:42501:You cannot hand your own task to someone else here%', r);
    r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_c')));
    perform pg_temp.rec('E2', 'order 1, step 2: and the date edit on that same task is still refused', r like 'err:42501%', r);
    perform pg_temp.rec('E2b', 'order 1: after both attempts the task is still hers, same date, nothing stamped',
      pg_temp.tv('t_c', 'assigned_to') = ovs1::text and pg_temp.tv('t_c', 'due_date') = (v_today + 3)::text and pg_temp.tv('t_c', 'original_due_date') is null, null);
    -- order 2: edit the date first, then hand it away
    r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_d')));
    r2 := pg_temp.att(ovs1, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('t_d')));
    perform pg_temp.rec('E3', 'order 2: date edit refused, then the hand-off refused', r like 'err:42501:You cannot change the due date%' and r2 like 'err:42501:You cannot hand your own task%', r || ' / ' || r2);
    -- variants of the hand-off
    r := pg_temp.att(ovs1, format('update public.task set assigned_to = null where id = %L', pg_temp.tid('t_d')));
    r2 := pg_temp.att(ovs1, format('update public.task set assigned_to = %L, due_date = due_date + 5 where id = %L', ovs2, pg_temp.tid('t_d')));
    r3 := pg_temp.att(ovs1, format('update public.task set assigned_to = %L where assigned_by = %L and assigned_to = %L', ovs2, ovs1, ovs1));
    perform pg_temp.rec('E4', 'hand-off variants refused: assigned_to = NULL, hand-off + date in one UPDATE, bulk hand-off of everything she created', r like 'err:42501%' and r2 like 'err:42501%' and r3 like 'err:42501%', r || ' / ' || r2 || ' / ' || r3);
    -- the same hand-off through the extension functions: nothing there writes assigned_to
    r := pg_temp.att(nina, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('t_d')));
    r2 := pg_temp.att(plain1, format('update public.task set assigned_to = %L where id = %L', plain2, pg_temp.tid('t_h')));
    r3 := pg_temp.att(null, format('update public.task set assigned_to = %L where id = %L', plain2, pg_temp.tid('t_d')), false, 'service_role');
    perform pg_temp.rec('E5', 'controls: an executive may still reassign her task (Operations path), the hand-off by a non-overseer answers exactly as before the migration, service_role may reassign',
      r = 'ok:1' and r2 = (select v from _base where k = 'b_hand_plain') and r3 = 'ok:1', r || ' / ' || r2 || ' (same as before the migration: ' || (select v from _base where k = 'b_hand_plain') || ') / ' || r3);
    -- why step 1 is the one that has to be closed: once a task IS someone else's, the date guard no longer applies to her
    perform pg_temp.att(nina, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('t_d')), true);
    r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_d')));
    perform pg_temp.rec('E6', 'RESIDUAL: after OPERATIONS moves a task she created to a colleague, she can still edit its date (she is its assigner). Not new; needs a decision', r = 'ok:1', r, 'INFO');
  exception when others then perform pg_temp.rec('E-ERR', 'section E aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- F. (a) FIRST extension: applies at once, one heads-up per approver, replay writes none
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    perform pg_temp.rec('F0', 'validation first (nothing written): reason 19 chars, padded 19, 501 chars, null reason, same date, null date, past date',
      pg_temp.sub(ovs1, 't_b', v_today + 5, repeat('a', 19)) like 'err:22023%' and pg_temp.sub(ovs1, 't_b', v_today + 5, '   ' || repeat('a', 19) || '   ') like 'err:22023%'
      and pg_temp.sub(ovs1, 't_b', v_today + 5, repeat('a', 501)) like 'err:22023%' and pg_temp.qry(ovs1, format('select public.task_extension_submit(%L, %L, null)::text', pg_temp.tid('t_b'), v_today + 5)) like 'err:22023%'
      and pg_temp.sub(ovs1, 't_b', v_today + 3, repeat('c', 40)) like 'err:22023%' and pg_temp.qry(ovs1, format('select public.task_extension_submit(%L, null, %L)::text', pg_temp.tid('t_b'), repeat('c', 40))) like 'err:22023%'
      and pg_temp.sub(ovs1, 't_e', v_today - 1, repeat('c', 40)) like 'err:22023%'
      and pg_temp.reqs('t_b') = 0 and pg_temp.tv('t_b', 'original_due_date') is null, null);
    -- boundary: exactly +7 takes the free route; +8 is NOT refused, it goes to an approver and leaves the free extension unused (t_b)
    r := pg_temp.sub(ovs1, 't_b', v_today + 3 + 8, repeat('b', 30));
    rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.rec('F1', 'a date 8 days after the due date is accepted as an APPROVAL request (pending, applied false), the date holds, NO self_service row, no heads-up',
      pg_temp.jv(r, 'kind') = 'approval' and pg_temp.jv(r, 'status') = 'pending' and pg_temp.jv(r, 'applied') = 'false' and pg_temp.tv('t_b', 'due_date') = (v_today + 3)::text
      and pg_temp.reqs('t_b', 'pending') = 1 and (select count(*) from public.task_extension_request where task_id = pg_temp.tid('t_b') and kind = 'self_service') = 0
      and cardinality(pg_temp.alerts_for(rid::text, 'task_extension_notice')) = 0 and pg_temp.ev('t_b', 'extension_applied') = 0, left(r, 200));
    perform pg_temp.rec('F1b', 'while that request waits her free extension still reads as available (an approval request does not use it up)',
      pg_temp.qry(ovs1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('t_b'))) = 'ok:true', null);
    r2 := pg_temp.dec(tl_a, rid::text, 'declined', 'Please keep the date.');
    perform pg_temp.rec('F1c', 'after a DECLINE of that +8 request the free extension is still available and the date is unchanged', pg_temp.jv(r2, 'status') = 'declined'
      and pg_temp.qry(ovs1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('t_b'))) = 'ok:true' and pg_temp.tv('t_b', 'due_date') = (v_today + 3)::text, left(r2, 120));
    r := pg_temp.sub(ovs1, 't_b', v_today + 3 + 7, repeat('b', 20));
    perform pg_temp.rec('F2', 'a date exactly 7 days out (20-char reason) still takes the free route and is applied now - after the declined +8 request', r like 'ok:%' and pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.tv('t_b', 'due_date') = (v_today + 10)::text, left(r, 200));
    -- the main case, t_a (carries reminder_stage / last_reminder_at)
    r := pg_temp.sub(ovs1, 't_a', v_today + 8, rs);
    rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.rec('F3', '(a) first extension on t_a applies AT ONCE: kind self_service, applied true, status applied, due date moved +3 -> +8', pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.jv(r, 'applied') = 'true' and pg_temp.tv('t_a', 'due_date') = (v_today + 8)::text, left(r, 220));
    perform pg_temp.rec('F3b', '(a) original_due_date stamped with the OLD date; reminder_stage and last_reminder_at cleared', pg_temp.tv('t_a', 'original_due_date') = (v_today + 3)::text and pg_temp.tv('t_a', 'reminder_stage') is null and pg_temp.tv('t_a', 'last_reminder_at') is null,
      pg_temp.tv('t_a', 'original_due_date') || ' stage=' || coalesce(pg_temp.tv('t_a', 'reminder_stage'), 'NULL'));
    perform pg_temp.rec('F3c', '(a) the DATABASE wrote exactly one extension_applied history line, by her, with the old and new date; and one request row (self_service, applied)',
      pg_temp.ev('t_a', 'extension_applied') = 1 and (select actor_id = ovs1 and detail like '%first extension%' from public.task_event where task_id = pg_temp.tid('t_a') and event = 'extension_applied')
      and (select count(*) from public.task_extension_request where task_id = pg_temp.tid('t_a') and kind = 'self_service' and status = 'applied' and requested_by = ovs1) = 1, null);
    -- recipients
    ex := pg_temp.exp_appr(pg_temp.tid('t_a'));
    got := pg_temp.alerts_for(rid::text, 'task_extension_notice');
    perform pg_temp.rec('F4', '(a) heads-up alerts: the recipients are EXACTLY the independently computed approver set (Team Leads, Home Director, operations holder; not her; no excluded / inactive login)',
      got = ex and cardinality(got) = cardinality(ex), 'expected=' || cardinality(ex) || ' got=' || cardinality(got));
  exception when others then perform pg_temp.rec('F-ERR', 'section F aborted', false, sqlstate || ' ' || sqlerrm); end;

  -- F (continued): who got nothing, no reason text, replay, other tasks, shapes
  begin
    select count(*)::int into n from public.system_alert a where a.source_entity_type = 'task_extension_request' and a.source_entity_id = rid::text
       and a.alert_type = 'task_extension_notice' and (a.assigned_to_user_id::uuid = ovs2 or a.assigned_to_user_id::uuid = ovs1 or a.assigned_to_user_id::uuid = plain1 or a.assigned_to_user_id::uuid = plain2);
    perform pg_temp.rec('F5', '(a) NO heads-up reached the requester, another overseer, or a plain / caregiver login', n = 0, 'n=' || n);
    perform pg_temp.rec('F5b', '(a) executives who hold no approver role got none either (they may decide a second request, but a heads-up is for the approver roles)',
      not exists (select 1 from public.system_alert a where a.source_entity_type = 'task_extension_request' and a.source_entity_id = rid::text and a.alert_type = 'task_extension_notice'
                   and a.assigned_to_user_id::uuid in (troy, nina, exec2) and a.assigned_to_user_id::uuid <> all (pg_temp.exp_appr(pg_temp.tid('t_a')))), null);
    perform pg_temp.rec('F5c', '(a) which approver roles were reached (INFO)', true,
      (select string_agg(distinct public.normalize_role(fa.assigned_role) || case when fa.additional_roles::text like '%operations%' then '+ops' else '' end, ',')
         from public.system_alert a join public.user_profile up on up.id = a.assigned_to_user_id::uuid join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where a.source_entity_type = 'task_extension_request' and a.source_entity_id = rid::text and a.alert_type = 'task_extension_notice'), 'INFO');
    select count(*)::int into n from public.system_alert a where a.source_entity_type = 'task_extension_request' and a.source_entity_id = rid::text and (a.title like '%' || mark || '%' or a.description like '%' || mark || '%');
    perform pg_temp.rec('F6', '(a) no alert carries the reason text (system_alert is readable by every signed-in login)', n = 0, 'alerts with the reason=' || n);
    select count(*)::int into n from public.system_alert a where a.source_entity_type = 'task_extension_request' and a.source_entity_id = rid::text and a.alert_type = 'task_extension_notice'
       and (a.alert_domain <> 'task' or a.severity <> 'info' or a.action_url <> '/tasks' or a.context_key is null);
    perform pg_temp.rec('F6b', '(a) alert shape: domain task, severity info, action /tasks, deterministic context_key', n = 0, 'bad=' || n);
    -- replay: the same notice again writes nothing (the notify function, and the whole flow re-entered)
    select count(*)::int into n from public.system_alert where source_entity_type = 'task_extension_request';
    r := pg_temp.qry(null, format('select public.task_extension_notify(%L, %L, %L, ''info'', ''x'', ''y'', false)::text', 'task_extension_notice', rid, pg_temp.tid('t_a')), true, 'postgres');
    select count(*)::int into n2 from public.system_alert where source_entity_type = 'task_extension_request';
    perform pg_temp.rec('F7', '(a) REPLAY: sending the same heads-up again writes ZERO new alerts (context_key per request + user)', r = 'ok:0' and n = n2, r || ' before=' || n || ' after=' || n2);
    -- an ordinary caller cannot invoke the notifier at all
    perform pg_temp.rec('F7b', '(a) a signed-in login cannot call the notifier / alert writer / approver lookup directly',
      pg_temp.qry(ovs1, format('select public.task_extension_notify(%L, %L, %L, ''info'', ''x'', ''y'', false)::text', 'task_extension_notice', rid, pg_temp.tid('t_a'))) like 'err:42501%'
      and pg_temp.qry(ovs1, format('select count(*)::text from public.task_extension_approvers(%L)', pg_temp.tid('t_a'))) like 'err:42501%', null);
    perform pg_temp.rec('F8', '(a) the first extension created NO approval task and NO pending request', (select count(*) from public.task where task_type = 'approval_request' and approval_category = 'task_extension' and source_entity_id = rid) = 0 and pg_temp.reqs('t_a', 'pending') = 0, null);
    -- other validations of the function (shape / who)
    perform pg_temp.rec('F9', 'a non-overseer cannot file; an executive cannot file on an overseer''s task; an overseer cannot file on another overseer''s; a task waiting for review cannot be extended; signed-out cannot call',
      pg_temp.sub(plain1, 't_h', v_today + 30, repeat('d', 40)) like 'err:42501:Only an Administrator Overseer%' and pg_temp.sub(nina, 't_c', v_today + 30, repeat('d', 40)) like 'err:42501%'
      and pg_temp.sub(ovs1, 't_g', v_today + 30, repeat('d', 40)) like 'err:42501%' and pg_temp.sub(ovs1, 't_f', v_today + 30, repeat('d', 40)) like 'err:22023%'
      and pg_temp.qry(null, format('select public.task_extension_submit(%L, %L, %L)::text', pg_temp.tid('t_c'), v_today + 30, repeat('d', 40)), false, 'anon') like 'err:42501%', null);
    perform pg_temp.rec('F10', 'walkthrough / MAR / recurring / past-due-report tasks and a task with no type cannot be extended (a NULL type is an ordinary task)',
      pg_temp.sub(ovs1, 't_w', v_today + 30, repeat('d', 40)) like 'err:42501%' and pg_temp.sub(ovs1, 't_m', v_today + 30, repeat('d', 40)) like 'err:42501%'
      and pg_temp.sub(ovs1, 't_r', v_today + 30, repeat('d', 40)) like 'err:42501%' and pg_temp.sub(ovs1, 't_p', v_today + 30, repeat('d', 40)) like 'err:42501%'
      and pg_temp.sub(ovs1, 't_null', v_today + 5, repeat('d', 40)) like 'ok:%', null);
    -- a task the same overseer could in theory ask on twice at once: the second is NOT a second self-service
    perform pg_temp.rec('F11', 'the unique index backs the rule: a second self_service row for the same task is refused even for the owner',
      pg_temp.att(null, format('insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, resolved_by, resolved_at) values (%L, %L, %L, %L, %L, ''self_service'', ''applied'', %L, now())',
        pg_temp.tid('t_a'), ovs1, v_today + 9, v_today + 8, repeat('r', 30), ovs1), false, 'postgres') like 'err:23505%', null);
    -- self-service seven-day limit is also a CHECK
    perform pg_temp.rec('F12', 'the 7-day limit on a self_service row is a CHECK, not only code (owner insert of +8 refused)',
      pg_temp.att(null, format('insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, resolved_by, resolved_at) values (%L, %L, %L, %L, %L, ''self_service'', ''applied'', %L, now())',
        pg_temp.tid('t_g'), ovs2, v_today + 3 + 8, v_today + 3, repeat('r', 30), ovs2), false, 'postgres') like 'err:23514%', null);
    -- first extension on a task already 5 days late: new date must be today or later and at most +7 from the CURRENT due date
    r := pg_temp.sub(ovs1, 't_e', v_today + 2, repeat('e', 30));
    perform pg_temp.rec('F13', 'a first extension on a task that is already late moves it to a future date (due -5 -> +2, exactly +7) and it is no longer overdue',
      r like 'ok:%' and pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.tv('t_e', 'due_date') = (v_today + 2)::text and pg_temp.tv('t_e', 'original_due_date') = (v_today - 5)::text, left(r, 160));
    -- the counter comes from the REQUEST RECORDS: an EXECUTIVE already moved the date of t_ex (D8, D8b: original_due_date stamped +6),
    -- and that must NOT use up her free first extension
    r := pg_temp.sub(ovs1, 't_ex', v_today + 9, repeat('x', 30), true);
    perform pg_temp.rec('F14', '(counter) after an EXECUTIVE already moved the date (original_due_date stamped), her first request IS still self-service: applied now, date +9, original_due_date still the very first date (+6), one self_service row',
      r like 'ok:%' and pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.jv(r, 'applied') = 'true' and pg_temp.tv('t_ex', 'due_date') = (v_today + 9)::text
      and pg_temp.tv('t_ex', 'original_due_date') = (v_today + 6)::text and pg_temp.reqs('t_ex') = 1 and pg_temp.ev('t_ex', 'extension_applied') = 1, left(r, 200));
    perform pg_temp.rec('F14b', '(counter) only ONE function writes original_due_date: the due-date guard (every other function that mentions it only reads it)',
      (select string_agg(proname, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~* 'original_due_date\s*(:=|=)\s*[a-z_.]' and prokind = 'f' and prosrc !~* 'where[^;]*original_due_date\s*=') = 'task_due_date_guard',
      (select string_agg(proname, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~* 'original_due_date\s*(:=|=)\s*[a-z_.]'), 'INFO');
  exception when others then perform pg_temp.rec('F2-ERR', 'section F (continued) aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- CNT. COUNTING (owner rule 2026-12-07): only an extension SHE makes herself, through task_extension_submit(), is her free first one.
  -- A date change by anyone else (executive, owner login, Operations holder, service role, table owner) neither uses it up nor makes the
  -- task look already extended - before her extension or after it. Counted from the task_extension_request rows, not original_due_date.
  --   scenario a: the mover moves the date (+4 -> +5), THEN she asks (+8): still free, applied now, original_due_date = the first date (+4)
  --   scenario b: she extends once (+4 -> +6), THEN the mover moves the date (+7), THEN she asks again: needs approval, the date stays +7
  ---------------------------------------------------------------------------------------------------------------------------------
  create function pg_temp.scn(p_label text, p_scn text, p_ovs uuid, p_mover uuid, p_mrole text, p_creator uuid) returns text language plpgsql as $f$
    declare v_today date := (now() at time zone 'America/Los_Angeles')::date; r text; res text; t uuid;
    begin
      perform set_config('app.recurring_task_rpc', 'on', true);
      t := pg_temp.mk(p_label, 'task', p_ovs, 'pending', v_today + 4, null, p_creator);
      perform set_config('app.recurring_task_rpc', 'off', true);
      if p_scn = 'a' then
        res := 'mv=' || pg_temp.att(p_mover, format('update public.task set due_date = due_date + 1 where id = %L', t), true, p_mrole);
        r := pg_temp.sub(p_ovs, p_label, v_today + 8, repeat('c', 30));
        res := res || ';kind=' || coalesce(pg_temp.jv(r, 'kind'), left(r, 80)) || ';applied=' || coalesce(pg_temp.jv(r, 'applied'), '-');
      else
        r := pg_temp.sub(p_ovs, p_label, v_today + 6, repeat('c', 30));
        res := 'first=' || coalesce(pg_temp.jv(r, 'kind'), left(r, 80));
        res := res || ';mv=' || pg_temp.att(p_mover, format('update public.task set due_date = due_date + 1 where id = %L', t), true, p_mrole);
        r := pg_temp.sub(p_ovs, p_label, v_today + 20, repeat('d', 30));
        res := res || ';kind=' || coalesce(pg_temp.jv(r, 'kind'), left(r, 80)) || ';applied=' || coalesce(pg_temp.jv(r, 'applied'), '-') || ';status=' || coalesce(pg_temp.jv(r, 'status'), '-');
      end if;
      return res || ';due=' || pg_temp.tv(p_label, 'due_date') || ';orig=' || coalesce(pg_temp.tv(p_label, 'original_due_date'), 'NULL')
        || ';nself=' || (select count(*) from public.task_extension_request where task_id = t and kind = 'self_service')
        || ';napp=' || (select count(*) from public.task_extension_request where task_id = t and kind = 'approval')
        || ';evt=' || pg_temp.ev(p_label, 'extension_applied');
    end $f$;
  begin
    declare
      sa text; sb text; ea text; eb text; oa text; ob text; fa_ok text;
      want_a text := format(';kind=self_service;applied=true;due=%s;orig=%s;nself=1;napp=0;evt=1', v_today + 8, v_today + 4);
      want_b text := format(';kind=approval;applied=false;status=pending;due=%s;orig=%s;nself=1;napp=1;evt=1', v_today + 7, v_today + 4);
    begin
      -- executive (Nina), owner login (Troy), service_role, table owner
      ea := pg_temp.scn('ca_exec', 'a', ovs1, nina, 'authenticated', nina);   eb := pg_temp.scn('cb_exec', 'b', ovs1, nina, 'authenticated', nina);
      perform pg_temp.rec('CNTa1', '(a) an EXECUTIVE moves the date first, then she asks: still her free first extension (self_service, applied, +8, original = the first date +4)', ea = 'mv=ok:1' || want_a, ea);
      perform pg_temp.rec('CNTb1', '(b) she extends once, an EXECUTIVE moves the date, her next request needs approval: pending, the date stays +7, one self_service row and one approval row', eb = 'first=self_service;mv=ok:1' || want_b, eb);
      oa := pg_temp.scn('ca_owner', 'a', ovs1, troy, 'authenticated', troy);  ob := pg_temp.scn('cb_owner', 'b', ovs1, troy, 'authenticated', troy);
      perform pg_temp.rec('CNTa2', '(a) the OWNER LOGIN moves the date first, then she asks: still free', oa = 'mv=ok:1' || want_a, oa);
      perform pg_temp.rec('CNTb2', '(b) she extends once, the OWNER LOGIN moves the date, her next request needs approval', ob = 'first=self_service;mv=ok:1' || want_b, ob);
      sa := pg_temp.scn('ca_svc', 'a', ovs1, null, 'service_role', nina);     sb := pg_temp.scn('cb_svc', 'b', ovs1, null, 'service_role', nina);
      perform pg_temp.rec('CNTa3', '(a) SERVICE ROLE moves the date first, then she asks: still free', sa = 'mv=ok:1' || want_a, sa);
      perform pg_temp.rec('CNTb3', '(b) she extends once, SERVICE ROLE moves the date, her next request needs approval', sb = 'first=self_service;mv=ok:1' || want_b, sb);
      sa := pg_temp.scn('ca_tbl', 'a', ovs1, null, 'postgres', nina);         sb := pg_temp.scn('cb_tbl', 'b', ovs1, null, 'postgres', nina);
      perform pg_temp.rec('CNTa4', '(a) the TABLE OWNER moves the date first, then she asks: still free', sa = 'mv=ok:1' || want_a, sa);
      perform pg_temp.rec('CNTb4', '(b) she extends once, the TABLE OWNER moves the date, her next request needs approval', sb = 'first=self_service;mv=ok:1' || want_b, sb);
      -- Operations holder (a plain login given the operations seat for this check only; undone below). She is the task's creator, which is
      -- what lets a non-executive edit the task, so the edit really happens (mv=ok:1) and the check is not vacuous.
      begin
        update public.functional_assignment fa set assigned_role = 'operations', additional_roles = '[]'::jsonb from public.user_profile up where lower(fa.user_email) = lower(up.email) and up.id = plain2;
        if not found then insert into public.functional_assignment (user_email, assigned_role, additional_roles) select up.email, 'operations', '[]'::jsonb from public.user_profile up where up.id = plain2; end if;
        oa := pg_temp.scn('ca_ops', 'a', ovs1, plain2, 'authenticated', plain2); ob := pg_temp.scn('cb_ops', 'b', ovs1, plain2, 'authenticated', plain2);
        raise exception '__undo__' using errcode = 'P0999';
      exception when others then if sqlstate <> 'P0999' then oa := 'ERR ' || sqlerrm; ob := oa; end if; end;
      perform pg_temp.rec('CNTa5', '(a) the OPERATIONS HOLDER moves the date first, then she asks: still free', oa = 'mv=ok:1' || want_a, oa);
      perform pg_temp.rec('CNTb5', '(b) she extends once, the OPERATIONS HOLDER moves the date, her next request needs approval', ob = 'first=self_service;mv=ok:1' || want_b, ob);
      -- the single definition the screen reads
      perform pg_temp.rec('CNTc', 'task_extension_free_available: true only for the assignee while no self_service row exists (fresh task: yes; after an executive moved it: yes; after her own extension: no; another overseer / a plain login / signed out: no)',
        pg_temp.qry(ovs1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('ca_exec'))) = 'ok:false'
        and pg_temp.qry(ovs1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('cb_exec'))) = 'ok:false'
        and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('ca_exec'))) = 'ok:false'
        and pg_temp.qry(plain1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('ca_exec'))) = 'ok:false'
        and pg_temp.qry(null, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('ca_exec')), false, 'anon') like 'err:42501%', null);
      perform set_config('app.recurring_task_rpc', 'on', true);
      perform pg_temp.mk('ca_fresh', 'task', ovs1, 'pending', v_today + 4);
      perform set_config('app.recurring_task_rpc', 'off', true);
      fa_ok := pg_temp.qry(ovs1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('ca_fresh')));
      perform pg_temp.att(nina, format('update public.task set due_date = due_date + 3 where id = %L', pg_temp.tid('ca_fresh')), true);
      perform pg_temp.rec('CNTd', 'task_extension_free_available is true on a fresh task and STILL true after an executive moved its date (original_due_date is stamped by then)',
        fa_ok = 'ok:true' and pg_temp.tv('ca_fresh', 'original_due_date') = (v_today + 4)::text
        and pg_temp.qry(ovs1, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('ca_fresh'))) = 'ok:true', fa_ok);
      -- a task handed to another overseer after the first one used her free extension: the new assignee cannot SEE that row, and the screen
      -- must still be told the truth (needs approval)
      perform pg_temp.att(null, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('cb_exec')), true, 'postgres');
      perform pg_temp.rec('CNTe', 'a task handed to ANOTHER overseer after the first used her free extension: the new assignee sees no request row, yet the function says needs approval (per task, one free extension)',
        pg_temp.qry(ovs2, format('select count(*)::text from public.task_extension_request where task_id = %L', pg_temp.tid('cb_exec'))) = 'ok:0'
        and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('cb_exec'))) = 'ok:false', null);
    end;
  exception when others then perform pg_temp.rec('CNT-ERR', 'section CNT (counting) aborted', false, sqlstate || ' ' || sqlerrm); end;

  -- REQ. the requester is never her own approver, even when she ALSO holds an approver seat (operations / team lead / home director through
  -- additional roles, or an executive seat through a second role row; her overseer row stays, so she is still locked as an overseer)
  begin
    declare ra text; rb text; rc text; rd text; re text;
    begin
      begin
        update public.functional_assignment fa set additional_roles = '["operations","compliance_manager","home_director"]'::jsonb
          from public.user_profile up where lower(fa.user_email) = lower(up.email) and up.id = ovs1;
        ra := pg_temp.qry(ovs1, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('ca_fresh')));
        rb := pg_temp.qry(null, format('select count(*)::text from public.task_extension_approvers(%L) where user_id = %L', pg_temp.tid('ca_fresh'), ovs1), false, 'postgres');
        insert into public.functional_assignment (user_email, assigned_role, additional_roles) select up.email, 'executive_director', '[]'::jsonb from public.user_profile up where up.id = ovs1;
        rc := pg_temp.qry(ovs1, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('ca_fresh')));
        rd := pg_temp.qry(null, format('select count(*)::text from public.task_extension_deciders(%L) where user_id = %L', pg_temp.tid('ca_fresh'), ovs1), false, 'postgres');
        re := pg_temp.qry(nina, format('select count(*)::text from public.task_extension_deciders(%L) where user_id = %L', pg_temp.tid('ca_fresh'), nina), false, 'postgres');
        raise exception '__undo__' using errcode = 'P0999';
      exception when others then if sqlstate <> 'P0999' then ra := 'ERR ' || sqlerrm; end if; end;
      perform pg_temp.rec('REQa', 'she holds operations + team lead + home director seats as well: she is NOT among the approvers of her own task, and cannot decide it',
        ra = 'ok:false' and rb = 'ok:0', ra || ' / ' || rb);
      perform pg_temp.rec('REQb', 'she ALSO holds an executive seat (second role row): she is NOT among the deciders of her own task, and cannot decide it; control: another executive IS a decider',
        rc = 'ok:false' and rd = 'ok:0' and re = 'ok:1', rc || ' / ' || rd || ' / ' || re);
    end;
  exception when others then perform pg_temp.rec('REQ-ERR', 'requester-never-approver check aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- G. (b) SECOND request: an approval task, the date does not move
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    r := pg_temp.sub(ovs1, 't_a', v_today + 8 + 30, rs);
    rid2 := (pg_temp.jv(r, 'request_id'))::uuid; apr := (pg_temp.jv(r, 'approval_task_id'))::uuid;
    perform pg_temp.rec('G1', '(b) the SECOND request on t_a is kind approval, status pending, applied false (and NOT capped at 7 days: +30 accepted)', pg_temp.jv(r, 'kind') = 'approval' and pg_temp.jv(r, 'status') = 'pending' and pg_temp.jv(r, 'applied') = 'false' and apr is not null, left(r, 220));
    perform pg_temp.rec('G2', '(b) the date did NOT move; original_due_date still the very first date; no second extension_applied line',
      pg_temp.tv('t_a', 'due_date') = (v_today + 8)::text and pg_temp.tv('t_a', 'original_due_date') = (v_today + 3)::text and pg_temp.ev('t_a', 'extension_applied') = 1, pg_temp.tv('t_a', 'due_date'));
    perform pg_temp.rec('G3', '(b) exactly ONE approval task exists for the request: type approval_request, category task_extension, pending, assigned to her, source_entity_id = the request, due date = the task''s CURRENT due date',
      (select count(*) from public.task where source_entity_id = rid2 and approval_category = 'task_extension') = 1
      and (select task_type = 'approval_request' and status = 'pending' and assigned_to = ovs1 and source_entity_type = 'task_extension_request' and due_date = v_today + 8 from public.task where id = apr), null);
    perform pg_temp.rec('G3b', '(b) the request row is linked to the approval task and holds the dates and reason; history lines written by the database',
      (select kind = 'approval' and status = 'pending' and approval_task_id = apr and previous_due_date = v_today + 8 and requested_due_date = v_today + 38 and reason like mark || '%' from public.task_extension_request where id = rid2)
      and pg_temp.ev('t_a', 'extension_requested') = 1 and (select count(*) from public.task_event where task_id = apr and event = 'created') = 1, null);
    ex := pg_temp.exp_appr(pg_temp.tid('t_a'), true);
    got := pg_temp.alerts_for(rid2::text, 'task_approval_requested');
    perform pg_temp.rec('G4', '(b) approval-needed alerts reach EXACTLY the independently computed decider set (approvers + executives, not her), none for the others',
      got = ex and cardinality(got) = cardinality(ex), 'expected=' || cardinality(ex) || ' got=' || cardinality(got));
    select count(*)::int into n from public.system_alert a where a.source_entity_id = rid2::text and (a.title like '%' || mark || '%' or a.description like '%' || mark || '%');
    perform pg_temp.rec('G4b', '(b) and these alerts carry no reason text either', n = 0, 'n=' || n);
    perform pg_temp.rec('G4c', '(b) no heads-up notice was written for the second request (the notice is for the first extension only)', cardinality(pg_temp.alerts_for(rid2::text, 'task_extension_notice')) = 0, null);
    r := pg_temp.sub(ovs1, 't_a', v_today + 8 + 40, repeat('z', 30));
    perform pg_temp.rec('G5', '(b) a THIRD request while the second is pending is refused 23505, nothing written', r like 'err:23505:This task already has a request for more time%' and pg_temp.reqs('t_a') = 2 and pg_temp.reqs('t_a', 'pending') = 1, r);
    perform pg_temp.rec('G5b', '(b) the partial unique index backs "one pending": a second pending row is refused even for the owner',
      pg_temp.att(null, format('insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status) values (%L, %L, %L, %L, %L, ''approval'', ''pending'')',
        pg_temp.tid('t_a'), ovs1, v_today + 60, v_today + 8, repeat('r', 30)), false, 'postgres') like 'err:23505%', null);
    -- request table RLS
    perform pg_temp.rec('G6', 'request table reads: she sees her own request; a decider (team lead) sees it; a plain login and another overseer see nothing',
      pg_temp.qry(ovs1, format('select count(*)::text from public.task_extension_request where id = %L', rid2)) = 'ok:1'
      and pg_temp.qry(tl_a, format('select count(*)::text from public.task_extension_request where id = %L', rid2)) = 'ok:1'
      and pg_temp.qry(plain1, format('select count(*)::text from public.task_extension_request where id = %L', rid2)) = 'ok:0'
      and pg_temp.qry(ovs2, format('select count(*)::text from public.task_extension_request where id = %L', rid2)) = 'ok:0', null);
    perform pg_temp.rec('G6b', 'request table writes: signed-in INSERT refused, UPDATE and DELETE touch 0 rows (policies), and she cannot edit her own request',
      pg_temp.att(ovs1, format('insert into public.task_extension_request (task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status) values (%L, %L, %L, %L, %L, ''approval'', ''pending'')', pg_temp.tid('t_g'), ovs1, v_today + 60, v_today + 3, repeat('r', 30))) like 'err:%'
      and pg_temp.att(ovs1, format('update public.task_extension_request set status = ''approved'' where id = %L', rid2)) like 'err:%'
      and pg_temp.att(ovs1, format('delete from public.task_extension_request where id = %L', rid2)) like 'err:%', null);
    -- the approver's inbox
    perform pg_temp.rec('G7', 'inbox: a team lead and an executive see the pending request with its approval task id; the requester, a plain login and another overseer see none',
      pg_temp.qry(tl_a, format('select count(*)::text from public.task_extension_inbox() where request_id = %L and approval_task_id = %L', rid2, apr)) = 'ok:1'
      and pg_temp.qry(nina, format('select count(*)::text from public.task_extension_inbox() where request_id = %L', rid2)) = 'ok:1'
      and pg_temp.qry(ovs1, 'select count(*)::text from public.task_extension_inbox()') = 'ok:0' and pg_temp.qry(plain1, 'select count(*)::text from public.task_extension_inbox()') = 'ok:0'
      and pg_temp.qry(ovs2, 'select count(*)::text from public.task_extension_inbox()') = 'ok:0', null);
  exception when others then perform pg_temp.rec('G-ERR', 'section G aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- I. (c) the requester cannot approve her own task by ANY direct write (trigger guard on the extension approval task)
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    perform pg_temp.rec('I0', 'starting point: the approval task for t_a is pending and assigned to her', (select status = 'pending' and assigned_to = ovs1 from public.task where id = apr), null);
    r := pg_temp.att(ovs1, format('update public.task set status = ''approved'' where id = %L', apr));
    perform pg_temp.rec('I1', '(c) requester: direct UPDATE status = approved is refused 42501', r like 'err:42501:An extension approval is decided by an approver%', r);
    r := pg_temp.att(ovs1, format('update public.task set status = ''approved'', approved_by = %L, closed_at = now(), reviewed_at = now() where id = %L and status = ''pending'' and task_type = ''approval_request''', ovs1, apr));
    perform pg_temp.rec('I2', '(c) requester: the exact claimApprovalDecision write (conditional update on status pending + task_type approval_request) is refused', r like 'err:42501%', r);
    perform pg_temp.rec('I3', '(c) requester: each protected column on its own is refused (approved_by, approval_category, task_type, due_date, assigned_to, reviewer_id, review_note, source_entity_id, closed_at, status = cancelled)',
      (select bool_and(pg_temp.att(ovs1, format('update public.task set %s where id = %L', s, apr)) like 'err:42501%')
         from (values ('approved_by = ' || quote_literal(ovs1)), ('approval_category = ''refund'''), ('task_type = ''task'''), ('due_date = due_date + 9'), ('assigned_to = ' || quote_literal(ovs2)),
                      ('reviewer_id = ' || quote_literal(ovs1)), ('review_note = ''ok'''), ('source_entity_id = ' || quote_literal(gen_random_uuid()::text)), ('closed_at = now()'), ('status = ''cancelled''')) v(s)), null);
    r := pg_temp.att(ovs1, format('select set_config(''app.task_extension_rpc'', ''on'', true); update public.task set status = ''approved'' where id = %L', apr));
    perform pg_temp.rec('I4', '(c) setting the door flag from a client session does NOT open it (the flag only counts for a non-signed-in database role)', r like 'err:42501%', r);
    r := pg_temp.att(ovs1, format('select set_config(''app.task_extension_rpc'', ''on'', true); update public.task set due_date = due_date + 9 where id = %L', pg_temp.tid('t_norm')));
    perform pg_temp.rec('I4b', '(c) ... the same for the due-date guard: flag from a client, date still refused', r like 'err:42501%', r);
    perform pg_temp.rec('I5', '(c) EVERYONE else is refused too, not only her: executive (Nina), owner login (Troy), a team lead, the home director, service_role, the table owner (postgres)',
      pg_temp.att(nina, format('update public.task set status = ''approved'' where id = %L', apr)) like 'err:42501%'
      and pg_temp.att(troy, format('update public.task set status = ''approved'' where id = %L', apr)) like 'err:42501%'
      and pg_temp.att(null, format('update public.task set status = ''approved'' where id = %L', apr), false, 'service_role') like 'err:42501%'
      and pg_temp.att(null, format('update public.task set status = ''approved'' where id = %L', apr), false, 'postgres') like 'err:42501%'
      and pg_temp.att(tl_a, format('update public.task set status = ''approved'' where id = %L', apr)) in ('ok:0')
      and (pg_temp.att(hd, format('update public.task set status = ''approved'' where id = %L', apr)) in ('ok:0') or pg_temp.att(hd, format('update public.task set status = ''approved'' where id = %L', apr)) like 'err:42501%'), null);
    perform pg_temp.rec('I5b', '(c) (a team lead cannot see the approval task through can_see_task, so her direct write matches 0 rows; a home director sees it and is refused by the guard; both decide through the function)', true,
      pg_temp.att(tl_a, format('update public.task set status = ''approved'' where id = %L', apr)) || ' / ' || pg_temp.att(hd, format('update public.task set status = ''approved'' where id = %L', apr)), 'INFO');
    r := pg_temp.att(ovs1, 'insert into public.task (title, acceptance_criteria, due_date, assigned_to, assigned_by, status, task_type, approval_category) values (''ZZ_PR1422_forged'', ''x'', ' || quote_literal(v_today + 3) || ', ' || quote_literal(ovs1) || ', ' || quote_literal(ovs1) || ', ''approved'', ''approval_request'', ''task_extension'')');
    r2 := pg_temp.att(nina, 'insert into public.task (title, acceptance_criteria, due_date, assigned_to, assigned_by, status, task_type, approval_category) values (''ZZ_PR1422_forged'', ''x'', ' || quote_literal(v_today + 3) || ', ' || quote_literal(ovs1) || ', ' || quote_literal(nina) || ', ''pending'', ''approval_request'', ''task_extension'')');
    r3 := pg_temp.att(null, 'insert into public.task (title, acceptance_criteria, due_date, assigned_to, assigned_by, status, task_type, approval_category) values (''ZZ_PR1422_forged'', ''x'', ' || quote_literal(v_today + 3) || ', ' || quote_literal(ovs1) || ', ' || quote_literal(ovs1) || ', ''approved'', ''approval_request'', ''task_extension'')', false, 'postgres');
    perform pg_temp.rec('I6', '(c) a FORGED already-approved extension approval task cannot be inserted by her, by an executive, or by the table owner', r like 'err:42501%' and r2 like 'err:42501%' and r3 like 'err:42501%', r || ' / ' || r2 || ' / ' || r3);
    r := pg_temp.att(ovs1, format('update public.task set last_activity_at = now(), description = ''my note'' where id = %L', apr));
    perform pg_temp.rec('I7', 'control: reminder / activity / description fields of the approval task are NOT protected (the sweep and the snooze menu keep working)', r = 'ok:1', r);
    r := pg_temp.dec(ovs1, rid2::text, 'approved', null, false);
    r2 := pg_temp.dec(ovs1, rid2::text, 'declined', 'no thanks', false);
    perform pg_temp.rec('I8', '(c) the decide function refuses the requester too (approve and decline)', r like 'err:42501%' and r2 like 'err:42501%', r || ' / ' || r2);
    perform pg_temp.rec('I9', '(c) after every attempt above the approval task is STILL pending, no approved_by / closed_at, and the task date has not moved',
      (select status = 'pending' and approved_by is null and closed_at is null and approval_category = 'task_extension' and task_type = 'approval_request' from public.task where id = apr)
      and pg_temp.tv('t_a', 'due_date') = (v_today + 8)::text and (select status from public.task_extension_request where id = rid2) = 'pending', null);
    -- control: another category of approval task still works exactly as before
    begin
      perform set_config('app.task_extension_rpc', 'off', true);
      insert into public.task (title, acceptance_criteria, due_date, assigned_to, assigned_by, status, task_type, approval_category, approval_amount)
      values ('ZZ_PR1422_refund', 'x', v_today + 3, ovs1, ovs1, 'pending', 'approval_request', 'refund', 10) returning id into rid;
      r := pg_temp.att(nina, format('update public.task set status = ''approved'', approved_by = %L, closed_at = now() where id = %L and status = ''pending'' and task_type = ''approval_request''', nina, rid));
      perform pg_temp.rec('I10', 'control: an ordinary approval task (category refund) is still approved with the generic write, so the guard is category-specific', r = 'ok:1', r);
      delete from public.task where id = rid;
    exception when others then perform pg_temp.rec('I10', 'control: an ordinary approval task (category refund) still works (fixture insert needs the live column rules; reported, not counted)', true, sqlstate || ' ' || sqlerrm, 'INFO'); end;
    perform pg_temp.rec('I11', 'RESIDUAL: she can still DELETE her own approval task (the guard is insert/update only). The request survives (FK set null) and an approver can still decide it from the inbox. Task delete belongs to #1424.',
      true, null, 'INFO');
  exception when others then perform pg_temp.rec('I-ERR', 'section I aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- J. who may decide: excluded / inactive / requester / plain, removal of the platform-owner fallback, agreement with the recurring-task rule
  ---------------------------------------------------------------------------------------------------------------------------------
  create function pg_temp.setrole(p_user uuid, p_role text) returns void language plpgsql as $f$
    begin
      update public.functional_assignment fa set assigned_role = p_role, additional_roles = '[]'::jsonb
        from public.user_profile up where lower(fa.user_email) = lower(up.email) and up.id = p_user;
      if not found then
        insert into public.functional_assignment (user_email, assigned_role, additional_roles) select up.email, p_role, '[]'::jsonb from public.user_profile up where up.id = p_user;
      end if;
    end $f$;
  begin
    perform pg_temp.rec('J0', 'who may decide t_a''s pending request right now: the requester no, a plain login no, another overseer no, a caregiver-style login no',
      pg_temp.qry(ovs1, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:false' and pg_temp.qry(plain1, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:false'
      and pg_temp.qry(ovs2, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:false'
      and pg_temp.qry(nina, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:true' and pg_temp.qry(troy, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:true'
      and pg_temp.qry(tl_a, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:true' and pg_temp.qry(hd, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a'))) = 'ok:true', null);
    perform pg_temp.rec('J0b', 'refusals leave the request pending: plain login, another overseer, invalid decision, decline without a note, unknown id, signed-out',
      pg_temp.dec(plain1, rid2::text, 'approved', null, false) like 'err:42501%' and pg_temp.dec(ovs2, rid2::text, 'approved', null, false) like 'err:42501%'
      and pg_temp.dec(nina, rid2::text, 'maybe', null, false) like 'err:22023%' and pg_temp.dec(nina, rid2::text, 'declined', '   ', false) like 'err:22023:Say why you are declining%'
      and pg_temp.dec(nina, gen_random_uuid()::text, 'approved', null, false) like 'err:P0002%'
      and pg_temp.qry(null, format('select public.task_extension_decide(%L, ''approved'', null)::text', rid2), false, 'anon') like 'err:42501%'
      and (select status from public.task_extension_request where id = rid2) = 'pending', null);
    -- a login that is EXCLUDED or INACTIVE cannot decide on any path, whatever role row it holds (flips undone)
    begin
      perform pg_temp.setrole(excl_u, 'executive_director');
      c1 := pg_temp.qry(excl_u, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a')));
      c2 := pg_temp.dec(excl_u, rid2::text, 'approved', null, false);
      c3 := pg_temp.qry(excl_u, 'select count(*)::text from public.task_extension_inbox()');
      c4 := pg_temp.qry(excl_u, 'select public.can_manage_recurring_tasks()::text');
      perform pg_temp.setrole(excl_u, 'compliance_manager');
      c5 := pg_temp.qry(excl_u, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a')));
      c6 := pg_temp.dec(excl_u, rid2::text, 'declined', 'x', false);
      perform pg_temp.setrole(inact_u, 'executive_director');
      c7 := pg_temp.qry(inact_u, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a')));
      c8 := pg_temp.dec(inact_u, rid2::text, 'approved', null, false);
      perform pg_temp.setrole(inact_u, 'home_director');
      c9 := pg_temp.qry(inact_u, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a')));
      perform pg_temp.setrole(plain2, 'compliance_manager');
      c10 := pg_temp.qry(plain2, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_a')));
      select exists (select 1 from public.task_extension_deciders(pg_temp.tid('t_a')) d where d.user_id in (excl_u, inact_u)) into in_dec;
      raise exception '__undo__' using errcode = 'P0999';
    exception when others then if sqlstate <> 'P0999' then perform pg_temp.rec('J1-ERR', 'excluded / inactive sub-block aborted', false, sqlstate || ' ' || sqlerrm); end if; end;

    perform pg_temp.rec('J1', 'EXCLUDED login given an executive row cannot decide: can_decide false, decide refused 42501, empty inbox',
        c1 = 'ok:false' and c2 like 'err:42501%' and c3 = 'ok:0', c1 || ' / ' || left(c2, 60) || ' / ' || c3);
    perform pg_temp.rec('J1b', 'EXCLUDED login given a team lead row cannot decide either', c5 = 'ok:false' and c6 like 'err:42501%', c5 || ' / ' || left(c6, 60));
    perform pg_temp.rec('J1c', 'INACTIVE login given an executive row, and one given a home director row, cannot decide', c7 = 'ok:false' and c8 like 'err:42501%' and c9 = 'ok:false', c7 || ' / ' || left(c8, 60) || ' / ' || c9);
    perform pg_temp.rec('J1d', 'neither is in the decider list at all (so no approval alert reaches them)', not in_dec, in_dec::text);
    perform pg_temp.rec('J1e', 'control: a plain ACTIVE, non-excluded login given the team lead row CAN decide (the role path works for a new hire; the exclusion is what blocks the others)', c10 = 'ok:true', c10);
    perform pg_temp.rec('J1f', 'INFO: the recurring-task rule alone would have let the excluded executive in (can_manage_recurring_tasks = ' || c4 || '); the exclusion is applied on top here', true, c4, 'INFO');
    -- no platform-owner fallback: with NO approver-role holder at all the owner is still a decider (he is an app_manager), and the heads-up simply has nobody to reach
    begin
      update public.functional_assignment fa set additional_roles = '[]'::jsonb where fa.additional_roles::text like '%operations%';
      update public.functional_assignment fa set assigned_role = 'caregiver'
       where public.normalize_role(fa.assigned_role) in ('home_director', 'compliance_manager', 'operations');
      select count(*) into n_appr from public.task_extension_approvers(pg_temp.tid('t_norm'));
      select count(*) into n_dec from public.task_extension_deciders(pg_temp.tid('t_norm'));
      s1 := pg_temp.qry(troy, format('select public.can_decide_task_extension(%L)::text', pg_temp.tid('t_norm')));
      s2 := pg_temp.sub(ovs1, 't_norm', v_today + 5, repeat('n', 30));
      s3 := pg_temp.sub(ovs1, 't_norm', v_today + 9, repeat('m', 30));
      select exists (select 1 from public.system_alert a where a.source_entity_id = pg_temp.jv(s3, 'request_id') and a.alert_type = 'task_approval_requested' and a.assigned_to_user_id::uuid = troy) into owner_alert;
      raise exception '__undo__' using errcode = 'P0999';
    exception when others then if sqlstate <> 'P0999' then perform pg_temp.rec('J2-ERR', 'no-fallback sub-block aborted', false, sqlstate || ' ' || sqlerrm); end if; end;

    perform pg_temp.rec('J2', 'NO FALLBACK NEEDED: with no Team Lead / Home Director / operations holder at all, approvers = 0 and the first extension still applies (heads_up_sent 0)',
        n_appr = 0 and pg_temp.jv(s2, 'kind') = 'self_service' and pg_temp.jv(s2, 'heads_up_sent') = '0', 'approvers=' || n_appr || ' ' || left(s2, 120));
    perform pg_temp.rec('J2b', '... and the owner (an app_manager) is still a decider and is the one alerted for the second request', s1 = 'ok:true' and owner_alert and n_dec >= 1, 'deciders=' || n_dec || ' owner_alerted=' || owner_alert);
    perform pg_temp.rec('J2c', 'the migration text and function bodies contain no platform-owner fallback',
        v_mig !~* 'platform_owner' and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('task_extension_approvers', 'task_extension_deciders', 'can_decide_task_extension', 'task_extension_submit', 'task_extension_decide') and prosrc ~* 'platform_owner') = 0, null);
    -- the executive part of the decider list is the same predicate as can_manage_recurring_tasks()
    declare bad text;
    begin
      select string_agg(left(u::text, 8), ',') into bad from unnest(array[nina, troy, exec2, hd, tl_a, tl_b, plain1, ovs2]) u
       where (pg_temp.qry(u, 'select public.can_manage_recurring_tasks()::text') = 'ok:true') is distinct from
             exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
                      where up.id = u and fa.assigned_role in ('executive_director', 'app_manager') and coalesce(up.is_active, false) and not coalesce(up.exclude_from_task_assignment, false));
      perform pg_temp.rec('J3', 'the executive tier that may decide == can_manage_recurring_tasks() for every login in the cast (disagreements listed)', bad is null, coalesce(bad, 'none'));
    end;
  exception when others then perform pg_temp.rec('J-ERR', 'section J aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- H. (b)(d) decisions: approve moves the date, decline does not and lets her ask again, first decision wins
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    -- approve (t_a)
    r := pg_temp.dec(tl_a, rid2::text, 'approved', 'Looks reasonable');
    perform pg_temp.rec('H1', '(b) a team lead APPROVES: claimed true, status approved, the date moves +8 -> +38 only now',
      pg_temp.jv(r, 'claimed') = 'true' and pg_temp.jv(r, 'status') = 'approved' and pg_temp.tv('t_a', 'due_date') = (v_today + 38)::text, left(r, 200));
    perform pg_temp.rec('H1b', '(b) original_due_date is still the FIRST date (+3); reminder_stage / last_reminder_at cleared; closes the approval task as approved with approved_by set',
      pg_temp.tv('t_a', 'original_due_date') = (v_today + 3)::text and pg_temp.tv('t_a', 'reminder_stage') is null and pg_temp.tv('t_a', 'last_reminder_at') is null
      and (select status = 'approved' and approved_by is not null and closed_at is not null from public.task where id = apr), null);
    perform pg_temp.rec('H1c', '(b) history: extension_approved on the task (with the note), approved on the approval task, request resolved by the approver',
      pg_temp.ev('t_a', 'extension_approved') = 1 and (select detail like '%Looks reasonable%' from public.task_event where task_id = pg_temp.tid('t_a') and event = 'extension_approved')
      and (select count(*) from public.task_event where task_id = apr and event = 'approved') = 1
      and (select status = 'approved' and resolved_by is not null and resolved_at is not null from public.task_extension_request where id = rid2), null);
    perform pg_temp.rec('H1d', '(b) the approval-needed alerts are resolved; the requester got ONE "granted" alert, with no reason text',
      cardinality(pg_temp.alerts_for(rid2::text, 'task_approval_requested', true)) = 0 and pg_temp.alerts_for(rid2::text, 'task_approval_granted') = array[ovs1]
      and not exists (select 1 from public.system_alert a where a.source_entity_id = rid2::text and (a.title like '%' || mark || '%' or a.description like '%' || mark || '%')), null);
    -- first decision wins
    r := pg_temp.dec(nina, rid2::text, 'approved', null);
    r2 := pg_temp.dec(hd, rid2::text, 'declined', 'too late', true);
    perform pg_temp.rec('H2', 'FIRST DECISION WINS: a second approver (approve or decline) after it was decided gets claimed false, status approved, and changes nothing',
      pg_temp.jv(r, 'claimed') = 'false' and pg_temp.jv(r, 'status') = 'approved' and pg_temp.jv(r2, 'claimed') = 'false' and pg_temp.jv(r2, 'status') = 'approved'
      and pg_temp.tv('t_a', 'due_date') = (v_today + 38)::text and pg_temp.ev('t_a', 'extension_approved') = 1 and pg_temp.ev('t_a', 'extension_declined') = 0
      and cardinality(pg_temp.alerts_for(rid2::text, 'task_approval_granted')) = 1 and cardinality(pg_temp.alerts_for(rid2::text, 'task_approval_declined')) = 0, left(r, 80) || ' / ' || left(r2, 80));
    perform pg_temp.rec('H3', 'inbox is empty again for the approvers once decided', pg_temp.qry(tl_a, 'select count(*)::text from public.task_extension_inbox() where request_id = ' || quote_literal(rid2)) = 'ok:0', null);

    -- decline (t_dec): the date does not move, closes as cancelled with the reason in review_note, and she may ask again
    r := pg_temp.sub(ovs1, 't_dec', v_today + 4, rs);
    r := pg_temp.sub(ovs1, 't_dec', v_today + 14, rs);
    rid := (pg_temp.jv(r, 'request_id'))::uuid; apr2 := (pg_temp.jv(r, 'approval_task_id'))::uuid;
    perform pg_temp.rec('H4', '(d) t_dec: first extension applied (+3 -> +4), second request pending', pg_temp.jv(r, 'kind') = 'approval' and pg_temp.tv('t_dec', 'due_date') = (v_today + 4)::text, left(r, 120));
    r := pg_temp.dec(tl_b, rid::text, 'declined', null, false);
    perform pg_temp.rec('H4b', '(d) decline without a reason refused, request still pending', r like 'err:22023:Say why you are declining%' and (select status from public.task_extension_request where id = rid) = 'pending', r);
    r := pg_temp.dec(tl_b, rid::text, 'declined', 'Please finish the walk-through first');
    perform pg_temp.rec('H5', '(d) DECLINE: claimed true, status declined; the date did NOT move (+4), original_due_date stays the first date',
      pg_temp.jv(r, 'claimed') = 'true' and pg_temp.jv(r, 'status') = 'declined' and pg_temp.tv('t_dec', 'due_date') = (v_today + 4)::text and pg_temp.tv('t_dec', 'original_due_date') = (v_today + 3)::text, left(r, 160));
    perform pg_temp.rec('H5b', '(d) the approval task is closed as CANCELLED with the reason in review_note (not approved, no approved_by); request carries resolution_note',
      (select status = 'cancelled' and review_note = 'Please finish the walk-through first' and approved_by is null and closed_at is not null from public.task where id = apr2)
      and (select resolution_note = 'Please finish the walk-through first' and status = 'declined' from public.task_extension_request where id = rid)
      and pg_temp.ev('t_dec', 'extension_declined') = 1 and (select count(*) from public.task_event where task_id = apr2 and event = 'declined' and to_status = 'cancelled') = 1, null);
    perform pg_temp.rec('H5c', '(d) she is told once ("declined ... you may ask again"); the approval-needed alerts are resolved',
      pg_temp.alerts_for(rid::text, 'task_approval_declined') = array[ovs1] and cardinality(pg_temp.alerts_for(rid::text, 'task_approval_requested', true)) = 0
      and (select description like '%may ask again%' from public.system_alert where source_entity_id = rid::text and alert_type = 'task_approval_declined'), null);
    r := pg_temp.sub(ovs1, 't_dec', v_today + 12, rs);
    rid2 := (pg_temp.jv(r, 'request_id'))::uuid; apr := (pg_temp.jv(r, 'approval_task_id'))::uuid;
    perform pg_temp.rec('H6', '(d) AFTER A DECLINE she can ask again: a new pending request and a NEW approval task; 3 requests on the task (applied, declined, pending)',
      pg_temp.jv(r, 'kind') = 'approval' and pg_temp.jv(r, 'status') = 'pending' and apr <> apr2 and pg_temp.reqs('t_dec') = 3 and pg_temp.reqs('t_dec', 'declined') = 1 and pg_temp.reqs('t_dec', 'pending') = 1, left(r, 120));
    r := pg_temp.dec(nina, rid2::text, 'approved', null);
    perform pg_temp.rec('H6b', '(d) and an executive approves the new one: the date moves +4 -> +12', pg_temp.jv(r, 'status') = 'approved' and pg_temp.tv('t_dec', 'due_date') = (v_today + 12)::text and pg_temp.tv('t_dec', 'original_due_date') = (v_today + 3)::text, left(r, 120));

    -- approve is refused (request stays pending, decline still possible) when the task is no longer extendable
    perform pg_temp.sub(ovs1, 't_close', v_today + 4, rs); r := pg_temp.sub(ovs1, 't_close', v_today + 14, rs); rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.att(null, format('update public.task set status = ''submitted'' where id = %L', pg_temp.tid('t_close')), true, 'postgres');
    r := pg_temp.dec(nina, rid::text, 'approved', null, false);
    perform pg_temp.rec('H7', 'approve is refused when the task is already submitted / closed; the request stays pending (so it can still be declined)', r like 'err:22023:The task is already closed%' and (select status from public.task_extension_request where id = rid) = 'pending', r);
    perform pg_temp.rec('H7b', '... and declining it works', pg_temp.jv(pg_temp.dec(nina, rid::text, 'declined', 'Task already sent for review'), 'status') = 'declined', null);
    perform pg_temp.sub(ovs1, 't_move', v_today + 4, rs); r := pg_temp.sub(ovs1, 't_move', v_today + 14, rs); rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.att(nina, format('update public.task set assigned_to = %L where id = %L', ovs2, pg_temp.tid('t_move')), true);
    r := pg_temp.dec(nina, rid::text, 'approved', null, false);
    perform pg_temp.rec('H8', 'approve is refused when the task moved to someone else since the request ("Decline it"); date unchanged', r like 'err:22023:The task has moved to someone else%' and pg_temp.tv('t_move', 'due_date') = (v_today + 4)::text, r);
    perform pg_temp.sub(ovs1, 't_bulk1', v_today + 4, rs); r := pg_temp.sub(ovs1, 't_bulk1', v_today + 14, rs); rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.att(null, format('update public.task set due_date = %L where id = %L', v_today + 30, pg_temp.tid('t_bulk1')), true, 'postgres');
    r := pg_temp.dec(nina, rid::text, 'approved', null, false);
    perform pg_temp.rec('H9', 'approve is refused when the task is already due on or after the requested date', r like 'err:22023:The task is already due on or after%', r);
    -- the approval task deleted by her (residual): the request survives and can still be decided
    perform pg_temp.sub(ovs1, 't_ret', v_today + 4, rs); r := pg_temp.sub(ovs1, 't_ret', v_today + 14, rs); rid := (pg_temp.jv(r, 'request_id'))::uuid; apr := (pg_temp.jv(r, 'approval_task_id'))::uuid;
    r2 := pg_temp.att(ovs1, format('delete from public.task where id = %L', apr), true);
    r := pg_temp.dec(nina, rid::text, 'approved', null);
    perform pg_temp.rec('H10', 'RESIDUAL: she deleted her own approval task (' || r2 || '); the request lost the link but an approver can still approve it and the date moves',
      pg_temp.jv(r, 'status') = 'approved' and pg_temp.tv('t_ret', 'due_date') = (v_today + 14)::text and (select approval_task_id is null from public.task_extension_request where id = rid), left(r, 120), 'INFO');
  exception when others then perform pg_temp.rec('H-ERR', 'section H aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- K. views, history table, grants, hygiene
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    perform pg_temp.rec('K1', 'v_task_metrics: same 22 columns, names and types as before the migration; still security_invoker',
      (select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'v_task_metrics') = (select s from _precols)
      and (select c from _precols) = (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'v_task_metrics')
      and (select coalesce(reloptions::text, '') like '%security_invoker=true%' from pg_class where oid = 'public.v_task_metrics'::regclass), (select c::text from _precols));
    select count(*)::int into n from _pre p join public.v_task_metrics v on v.task_id = p.task_id where to_jsonb(v) is distinct from p.j;
    perform pg_temp.rec('K2', 'v_task_metrics: every row that existed before the migration reads exactly the same after it (original_due_date is NULL for all of them)', n = 0, 'changed rows=' || n);
    perform pg_temp.rec('K3', 'v_task_metrics: days_late counts from the ORIGINAL due date (t_e was 5 days late, extended to +2: days_late stays 5 and it is no longer overdue; the unextended twin t_over is 5 and overdue)',
      (select days_late = 5 and not is_overdue from public.v_task_metrics where task_id = pg_temp.tid('t_e')) and (select days_late = 5 and is_overdue from public.v_task_metrics where task_id = pg_temp.tid('t_over'))
      and (select days_late = 0 and not is_overdue from public.v_task_metrics where task_id = pg_temp.tid('t_a')), null);
    -- task_event append-only
    r := pg_temp.att(ovs1, format('update public.task_event set detail = ''rewritten'' where task_id = %L', pg_temp.tid('t_a')));
    r2 := pg_temp.att(ovs1, format('delete from public.task_event where task_id = %L', pg_temp.tid('t_a')));
    perform pg_temp.rec('K4', 'task_event: a signed-in login can no longer rewrite or erase history (no privilege / policy)', r like 'err:%' and r2 like 'err:%', r || ' / ' || r2);
    begin
      create policy zz_tmp_upd on public.task_event for update to authenticated using (true) with check (true);
      create policy zz_tmp_del on public.task_event for delete to authenticated using (true);
      grant update, delete on public.task_event to authenticated;
      r := pg_temp.att(ovs1, format('update public.task_event set detail = ''x'' where task_id = %L', pg_temp.tid('t_a')));
      r2 := pg_temp.att(ovs1, format('delete from public.task_event where task_id = %L', pg_temp.tid('t_a')));
      x := r || ' / ' || r2;
      raise exception '__undo__' using errcode = 'P0999';
    exception when others then if sqlstate <> 'P0999' then x := 'ERR ' || sqlerrm; end if; end;
    perform pg_temp.rec('K5', 'task_event: even if privilege + policy were re-added, the trigger alone still refuses (backstop)', x like 'err:42501:The task history cannot be edited or deleted.% / err:42501:The task history cannot be edited or deleted.%', x);
    r := pg_temp.att(null, format('delete from public.task where id = %L', pg_temp.tid('t_del')), true, 'postgres');
    select count(*)::int into n from public.task_event where task_id = pg_temp.tid('t_del');
    perform pg_temp.rec('K6', 'deleting a TASK still removes its history (foreign-key cascade runs as the owner under the append-only trigger)', r = 'ok:1' and n = 0, r || ' events_left=' || n);
    perform pg_temp.rec('K7', 'grants: anon has NO execute on the RPCs; authenticated has them; the helpers, notifier and guards are not callable by authenticated',
      not has_function_privilege('anon', 'public.task_extension_submit(uuid,date,text)', 'execute') and not has_function_privilege('anon', 'public.task_extension_decide(uuid,text,text)', 'execute')
      and not has_function_privilege('anon', 'public.task_extension_inbox()', 'execute') and not has_function_privilege('anon', 'public.can_decide_task_extension(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.task_extension_free_available(uuid)', 'execute') and has_function_privilege('authenticated', 'public.task_extension_free_available(uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.task_extension_submit(uuid,date,text)', 'execute') and has_function_privilege('authenticated', 'public.task_extension_decide(uuid,text,text)', 'execute')
      and has_function_privilege('authenticated', 'public.task_extension_inbox()', 'execute') and has_function_privilege('authenticated', 'public.can_decide_task_extension(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.task_extension_approvers(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.task_extension_deciders(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.task_extension_notify(text,uuid,uuid,text,text,text,boolean)', 'execute') and not has_function_privilege('authenticated', 'public.task_extension_alert(text,uuid,uuid,text,text,text)', 'execute')
      and not has_function_privilege('authenticated', 'public.task_due_date_guard()', 'execute') and not has_function_privilege('authenticated', 'public.task_extension_approval_guard()', 'execute')
      and not has_function_privilege('authenticated', 'public.task_event_append_only()', 'execute'), null);
    perform pg_temp.rec('K8', 'request table: RLS on; anon no privilege; authenticated SELECT only; exactly 4 policies (1 select + 3 deny)',
      (select relrowsecurity from pg_class where oid = 'public.task_extension_request'::regclass)
      and not has_table_privilege('anon', 'public.task_extension_request', 'select') and has_table_privilege('authenticated', 'public.task_extension_request', 'select')
      and not has_table_privilege('authenticated', 'public.task_extension_request', 'insert') and not has_table_privilege('authenticated', 'public.task_extension_request', 'update')
      and not has_table_privilege('authenticated', 'public.task_extension_request', 'delete') and not has_table_privilege('authenticated', 'public.task_extension_request', 'truncate')
      and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'task_extension_request') = 4, null);
    perform pg_temp.rec('K9', 'the category check now lists task_extension and still lists the 19 original values (the form is unchanged: the client list is not touched here)',
      (select pg_get_constraintdef(oid) like '%task_extension%' and pg_get_constraintdef(oid) like '%payment_plan%' and pg_get_constraintdef(oid) like '%policy_exception%' from pg_constraint where conrelid = 'public.task'::regclass and conname = 'task_approval_category_check'), null);
    perform pg_temp.rec('K10', 'no billing / payer / invoice / payment / vendor / payout object is referenced by the migration text (the existing approval-category names in the CHECK list are not objects)', regexp_replace(v_mig, '''(payment_plan|write_off|fee_waiver|refund|ap_disbursement|rate_exception|vendor_contract|contractor_rate)''', '', 'g') !~* 'accounting_|billing|payer|invoice|payment|check_register|contractor|vendor|intercompany|1099|payout', null);
    perform pg_temp.rec('K11', 'no destructive statement in the migration (drop table/schema/column/type, truncate, delete from, alter column type)', v_mig !~* '\m(drop (table|schema|column|type|database)|truncate|delete from)\M' and v_mig !~* 'alter column .* type', null);
    perform pg_temp.rec('K12', 'the two triggers on task are BEFORE and fire only for their own columns / types; the three older guards are still attached',
      (select count(*) from pg_trigger where tgrelid = 'public.task'::regclass and tgname in ('trg_task_due_date_guard', 'trg_task_extension_approval_guard') and not tgisinternal) = 2
      and (select count(*) from pg_trigger where tgrelid = 'public.task'::regclass and tgname in ('trg_task_mar_check_item_guard', 'trg_task_walkthrough_item_guard') and not tgisinternal) = 2, null);
  exception when others then perform pg_temp.rec('K-ERR', 'section K aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- O. (owner rule 2026-12-07, second ruling) no dead end: a task already more than 7 days overdue, the 7 / 8 day line, and the free
  --    extension is used up ONLY by a request that took the free route (a pending / approved / declined approval request never does)
  ---------------------------------------------------------------------------------------------------------------------------------
  begin
    perform pg_temp.mk('o_10', 'task', ovs2, 'pending', v_today - 10); perform pg_temp.mk('o_8', 'task', ovs2, 'pending', v_today - 8);
    perform pg_temp.mk('o_7', 'task', ovs2, 'pending', v_today - 7);   perform pg_temp.mk('o_6', 'task', ovs2, 'pending', v_today - 6);
    perform pg_temp.mk('o_ap', 'task', ovs2, 'pending', v_today + 3);
    -- 10 days overdue: before this rule every date was refused ("at most 7 days" for a future date, "not in the past" for the rest)
    r := pg_temp.sub(ovs2, 'o_10', v_today, rs);
    rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.rec('O1', 'a task 10 days overdue: asking for today is accepted as an APPROVAL request (pending), the date holds at -10, ONE approval task, NO self_service row, no heads-up notice',
      pg_temp.jv(r, 'kind') = 'approval' and pg_temp.jv(r, 'status') = 'pending' and pg_temp.tv('o_10', 'due_date') = (v_today - 10)::text and pg_temp.reqs('o_10', 'pending') = 1
      and (select count(*) from public.task where task_type = 'approval_request' and approval_category = 'task_extension' and source_entity_id = rid) = 1
      and (select count(*) from public.task_extension_request where task_id = pg_temp.tid('o_10') and kind = 'self_service') = 0
      and cardinality(pg_temp.alerts_for(rid::text, 'task_extension_notice')) = 0, left(r, 200));
    perform pg_temp.rec('O1b', '... and the approvers + executives are asked (approval alerts == the independently computed decider set, not her)',
      pg_temp.alerts_for(rid::text, 'task_approval_requested') = pg_temp.exp_appr(pg_temp.tid('o_10'), true), 'expected=' || cardinality(pg_temp.exp_appr(pg_temp.tid('o_10'), true)));
    perform pg_temp.rec('O1c', '... her free extension is still available while that request waits',
      pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('o_10'))) = 'ok:true', null);
    r := pg_temp.sub(ovs2, 'o_10', v_today + 1, rs, false);
    perform pg_temp.rec('O1d', '... and a second request while it waits is refused 23505 (one pending at a time)', r like 'err:23505%', r);
    r := pg_temp.dec(nina, rid::text, 'approved', 'Understood.');
    perform pg_temp.rec('O2', 'an executive approves it: the date moves -10 -> today, and her free extension is STILL available (an approved approval request does not use it up)',
      pg_temp.jv(r, 'status') = 'approved' and pg_temp.tv('o_10', 'due_date') = v_today::text and pg_temp.tv('o_10', 'original_due_date') = (v_today - 10)::text
      and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('o_10'))) = 'ok:true' and pg_temp.reqs('o_10', 'approved') = 1, left(r, 160));
    r := pg_temp.sub(ovs2, 'o_10', v_today + 7, rs);
    perform pg_temp.rec('O2b', 'her next request for a date exactly 7 days after the new due date takes the FREE route (self_service, applied now) ...',
      pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.jv(r, 'applied') = 'true' and pg_temp.tv('o_10', 'due_date') = (v_today + 7)::text
      and (select count(*) from public.task_extension_request where task_id = pg_temp.tid('o_10') and kind = 'self_service') = 1 and cardinality(pg_temp.alerts_for(pg_temp.jv(r, 'request_id'), 'task_extension_notice')) > 0, left(r, 200));
    r := pg_temp.sub(ovs2, 'o_10', v_today + 9, rs, false);
    perform pg_temp.rec('O2c', '... and NOW the free extension is used: the next request, even for 2 days, needs approval', pg_temp.jv(r, 'kind') = 'approval'
      and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('o_10'))) = 'ok:false', left(r, 160));
    -- exactly 8 days overdue: today is due + 8 -> approval; exactly 7: today is due + 7 -> free; 6: free
    r := pg_temp.sub(ovs2, 'o_8', v_today, rs);
    perform pg_temp.rec('O3', 'a task exactly 8 days overdue: today is 8 days after the due date -> approval request, free extension unused, the date holds',
      pg_temp.jv(r, 'kind') = 'approval' and pg_temp.tv('o_8', 'due_date') = (v_today - 8)::text
      and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('o_8'))) = 'ok:true' and (select count(*) from public.task_extension_request where task_id = pg_temp.tid('o_8') and kind = 'self_service') = 0, left(r, 160));
    r := pg_temp.sub(ovs2, 'o_7', v_today, rs);
    perform pg_temp.rec('O4', 'a task exactly 7 days overdue: today is exactly 7 days after the due date -> the FREE route, applied now, due date today',
      pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.jv(r, 'applied') = 'true' and pg_temp.tv('o_7', 'due_date') = v_today::text and pg_temp.tv('o_7', 'original_due_date') = (v_today - 7)::text, left(r, 200));
    r := pg_temp.sub(ovs2, 'o_6', v_today, rs);
    perform pg_temp.rec('O5', 'a task 6 days overdue: the free route too', pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.tv('o_6', 'due_date') = v_today::text, left(r, 160));
    r := pg_temp.sub(ovs2, 'o_7', v_today - 1, rs, false);
    perform pg_temp.rec('O6', 'a date in the past is still refused on an overdue task (22023), whichever route', r like 'err:22023%' and pg_temp.sub(ovs2, 'o_10', v_today - 1, rs, false) like 'err:22023%', r);
    -- a request that goes to approval because its date is far out never uses the free extension, in any of its three outcomes
    r := pg_temp.sub(ovs2, 'o_ap', v_today + 3 + 20, rs); rid := (pg_temp.jv(r, 'request_id'))::uuid;
    perform pg_temp.rec('O7', 'a +20 days request on a current task is an approval request and leaves the free extension available', pg_temp.jv(r, 'kind') = 'approval'
      and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('o_ap'))) = 'ok:true', left(r, 120));
    r := pg_temp.dec(tl_a, rid::text, 'declined', 'Too long.');
    perform pg_temp.rec('O7b', 'declined: still available, date unchanged', pg_temp.jv(r, 'status') = 'declined' and pg_temp.tv('o_ap', 'due_date') = (v_today + 3)::text
      and pg_temp.qry(ovs2, format('select public.task_extension_free_available(%L)::text', pg_temp.tid('o_ap'))) = 'ok:true', left(r, 120));
    r := pg_temp.sub(ovs2, 'o_ap', v_today + 3 + 7, rs);
    perform pg_temp.rec('O7c', 'then a +7 request takes the free route (after the declined far request)', pg_temp.jv(r, 'kind') = 'self_service' and pg_temp.tv('o_ap', 'due_date') = (v_today + 10)::text, left(r, 160));
    perform pg_temp.rec('O8', 'one self_service row per task still holds across all of section O (never more than one on any task)',
      (select max(c) from (select count(*) c from public.task_extension_request where kind = 'self_service' and task_id in (select id from _ids where label like 'o\_%') group by task_id) q) = 1, null);
  exception when others then perform pg_temp.rec('O-ERR', 'section O aborted', false, sqlstate || ' ' || sqlerrm); end;

  ---------------------------------------------------------------------------------------------------------------------------------
  -- L. rollback, then re-apply
  ---------------------------------------------------------------------------------------------------------------------------------
  select count(*)::int into n from public.task where task_type = 'approval_request' and approval_category = 'task_extension';
  select count(*)::int into n2 from public.system_alert where source_entity_type = 'task_extension_request';
  perform pg_temp.rec('L0', 'before the rollback the proof really has extension approval tasks and alerts to remove', n > 0 and n2 > 0, 'tasks=' || n || ' alerts=' || n2, 'INFO');
  begin execute v_rb; perform pg_temp.rec('L1', 'the rollback file runs (with extension approval tasks and alerts present)', true, 'ok');
  exception when others then perform pg_temp.rec('L1', 'the rollback file runs (with extension approval tasks and alerts present)', false, sqlstate || ' ' || sqlerrm); end;
  frb := pg_temp.fp();
  perform pg_temp.rec('L2', 'after rollback the schema state == the state BEFORE the migration (columns, constraints incl. the category check, view def, policies, triggers, grants, functions)', frb = f0, f0 || ' / ' || frb);
  select count(*)::int into n from information_schema.columns where table_schema = 'public' and table_name = 'task' and column_name = 'original_due_date';
  perform pg_temp.rec('L3', 'after rollback: column, table and every new function are gone; old task_event UPDATE/DELETE policies are back', n = 0 and to_regclass('public.task_extension_request') is null
    and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'task_extension%' or proname in ('can_decide_task_extension','task_due_date_guard','task_event_append_only','task_assignee_is_overseer'))) = 0
    and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'task_event' and policyname in ('task_event_update', 'task_event_delete')) = 2, null);
  select count(*)::int into n from public.task where task_type = 'approval_request' and approval_category = 'task_extension';
  select count(*)::int into n2 from public.system_alert where source_entity_type = 'task_extension_request';
  perform pg_temp.rec('L3b', 'after rollback: no extension approval task and no extension alert is left behind', n = 0 and n2 = 0, 'tasks=' || n || ' alerts=' || n2);
  r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_b')));
  perform pg_temp.rec('L4', 'after rollback the old behaviour is back (overseer can move her date again) - proves the rollback really removed the guard', r = 'ok:1', r, 'INFO');
  begin execute v_mig; perform pg_temp.rec('L5', 'the migration re-applies cleanly after the rollback', true, 'ok');
  exception when others then perform pg_temp.rec('L5', 'the migration re-applies cleanly after the rollback', false, sqlstate || ' ' || sqlerrm); end;
  fre := pg_temp.fp();
  perform pg_temp.rec('L6', 'state after re-apply == state after the first apply', fre = fa1, fa1 || ' / ' || fre);
  r := pg_temp.att(ovs1, format('update public.task set due_date = due_date + 5 where id = %L', pg_temp.tid('t_re')));
  r2 := pg_temp.sub(ovs1, 't_re', v_today + 6, repeat('s', 30));
  r3 := pg_temp.sub(ovs1, 't_re', v_today + 20, repeat('s', 30), false);
  perform pg_temp.rec('L7', 'after re-apply: guard works again (refused), a first request applies, a second becomes a pending approval',
    r like 'err:42501%' and pg_temp.jv(r2, 'kind') = 'self_service' and pg_temp.jv(r3, 'kind') = 'approval', r || ' / ' || left(r2, 50) || ' / ' || left(r3, 50));

  ---------------------------------------------------------------------------------------------------------------------------------
  -- M. live functions this migration depends on (md5 of prosrc read from live on 2026-12-07; on a replica they are INFO only)
  ---------------------------------------------------------------------------------------------------------------------------------
  for t in select * from (values ('can_see_task', '2522670bed3d1585ee926190eecb779e'), ('is_exec_or_home_director', '26da404a4ee69cbfa07ccaf381dfa503'), ('overseer_lock_applies', 'd764919860e7ee3425d25aea5879b32d'),
                                 ('can_manage_recurring_tasks', 'c7d91b491bae962c4e2a60efed7c851a'), ('task_walkthrough_item_guard', '4d415fffeabd541dfb8d46e49213fdc6'), ('task_mar_check_item_guard', 'ce5f1c65c5df0704a92876359b9d5272'),
                                 ('task_recurring_task_guard', 'aad1ec06a271c5af34cff703a98f18b8'), ('effective_actor_uuid', '6679dbc85a8d7a17ffb1c2a7f8347fd8'), ('weekly_insurance_platform_owner', '83bf2e514d291c95d26b51c90a7fcddd'),
                                 ('_has_functional_role', '4285d2d96bb143ce8206fd46422a12a9'), ('task_reassignment_request_touch', '1c4318bee4240d4113d86fad7eb15623')) v(fn, h) loop
    select md5(prosrc) into x from pg_proc where pronamespace = 'public'::regnamespace and proname = t.fn limit 1;
    perform pg_temp.rec('M-' || t.fn, 'live prosrc md5 of ' || t.fn || ' still equals the value the PR relies on', x = t.h, x,
      case when to_regclass('supabase_migrations.schema_migrations') is not null then 'CHK' else 'INFO' end);
  end loop;

  ---------------------------------------------------------------------------------------------------------------------------------
  select count(*) filter (where kind = 'CHK' and ok), count(*) filter (where kind = 'CHK' and not ok), count(*) filter (where kind = 'INFO') into npass, nfail, ninfo from _r;
  select string_agg(case when kind = 'INFO' then 'INFO ' when ok then 'PASS ' else 'FAIL ' end || id || ' | ' || claim || coalesce(' | ' || act, ''), E'\n' order by _r.n) into rep from _r;
  raise exception E'\nPR1422 PROOF: % pass, % fail, % info (rolled back; nothing persisted)\n%', npass, nfail, ninfo, rep;
end
$batch$;
