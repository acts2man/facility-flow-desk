-- LIVE DRY RUN, part 1 of 4: pre-flight. READ-ONLY. Every failure here is a planned STOP that happens before any write.
-- Every message that starts "MEDICATION-RBAC STOP:" means the batch refused to go on and changed nothing.
do $pf$
declare
  rec record; v_md5 text; v_sha text; bad text := ''; n bigint; v_max text; v_obj text; v_role text; v_pool int; v_homes int;
  c_my_stamp constant text := '20261204000000';
begin
  -- 1. The embedded texts are exactly the ones whose hashes were written down (md5 AND sha256), before anything else.
  select count(*) filter (where kind = 'ddl'), count(*) filter (where kind = 'harness') into n, v_homes from rbac_texts;
  if n <> 6 or v_homes <> 3 then raise exception 'MEDICATION-RBAC STOP: expected 6 migration texts and 3 harness texts, found % and % (nothing executed)', n, v_homes; end if;
  for rec in select * from rbac_texts order by ord loop
    v_md5 := md5(rec.body); v_sha := encode(sha256(convert_to(rec.body, 'UTF8')), 'hex');
    if v_md5 <> rec.want_md5 or v_sha <> rec.want_sha256 then
      bad := bad || format(E'\n  %s: md5 got %s want %s | sha256 got %s want %s', rec.k, v_md5, rec.want_md5, v_sha, rec.want_sha256);
    end if;
    insert into pf_echo (k, v) values ('text ' || rec.k, format('%s B  md5 %s  sha256 %s (full values compared, ok)', octet_length(convert_to(rec.body, 'UTF8')), left(v_md5, 12), left(v_sha, 12)));
  end loop;
  if bad <> '' then raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH, nothing executed:%', bad; end if;

  -- 2. The session is the owner role, and it can step into the three roles the proof acts as.
  insert into pf_echo (k, v) values ('current_user / session_user', current_user || ' / ' || session_user);
  if current_user in ('authenticated', 'anon') then raise exception 'MEDICATION-RBAC STOP: the session runs as %, not as the owner role (the user-table guards would refuse the seat setup)', current_user; end if;
  foreach v_role in array array['authenticated', 'anon', 'service_role'] loop
    begin
      execute format('set local role %I', v_role); execute 'reset role';
    exception when others then
      raise exception 'MEDICATION-RBAC STOP: cannot switch to role % (%)', v_role, sqlerrm;
    end;
  end loop;

  -- 3. Nobody else has the three tables open. (Counts any other session that holds or waits for a lock on them.)
  select count(distinct l.pid) into n from pg_locks l
   where l.pid <> pg_backend_pid()
     and l.relation in (to_regclass('public.medication'), to_regclass('public.medication_log'), to_regclass('public.functional_assignment'));
  insert into pf_echo (k, v) values ('other sessions holding or waiting for locks on medication, medication_log, functional_assignment', n::text);
  if n > 0 then raise exception 'MEDICATION-RBAC STOP: % other session(s) hold or wait for locks on medication, medication_log or functional_assignment; nothing was changed', n; end if;

  -- 4. None of the things this batch creates exists yet (otherwise the overseer work is live, or an earlier run leaked).
  select string_agg(o, ', ') into v_obj from unnest(array['public.overseer_can_access_resident(text)', 'public.overseer__is_overseer()', 'public.overseer__role()',
      'public.overseer__my_homes()', 'public.overseer__home_ok(uuid)', 'public.overseer_lock_applies()', 'public.overseer_home_facility_ok(uuid)',
      'public.overseer_home_room_ok(uuid)', 'public.medication_access_level()']) o where to_regprocedure(o) is not null;
  if v_obj is not null then raise exception 'MEDICATION-RBAC STOP: these functions already exist: %', v_obj; end if;
  select string_agg(o, ', ') into v_obj from unnest(array['public.medication_audit', 'public.medication_audit_failure', 'rbac_t']) o where to_regclass(o) is not null or to_regnamespace(o) is not null;
  if v_obj is not null then raise exception 'MEDICATION-RBAC STOP: these objects already exist: %', v_obj; end if;

  -- 5. The two tables are exactly what was read on 2026-12-02: one open policy each, no triggers, DELETE granted, 0 and 1 rows.
  select count(*) into n from pg_policy p where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)
     and p.polname = 'authenticated_all' and p.polcmd = '*' and p.polpermissive and pg_get_expr(p.polqual, p.polrelid) = 'true' and pg_get_expr(p.polwithcheck, p.polrelid) = 'true';
  if n <> 2 or (select count(*) from pg_policy where polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)) <> 2 then
    raise exception 'MEDICATION-RBAC STOP: the policies on medication / medication_log are not exactly the two open authenticated_all policies read earlier'; end if;
  select count(*) into n from pg_trigger t where not t.tgisinternal and t.tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass);
  if n <> 0 then raise exception 'MEDICATION-RBAC STOP: % trigger(s) exist on medication / medication_log; expected none', n; end if;
  if not (has_table_privilege('authenticated', 'public.medication', 'DELETE') and has_table_privilege('authenticated', 'public.medication_log', 'DELETE'))
     or has_table_privilege('anon', 'public.medication', 'SELECT') or has_table_privilege('anon', 'public.medication_log', 'SELECT') then
    raise exception 'MEDICATION-RBAC STOP: the table privileges are not the ones read earlier (authenticated has DELETE, anon has nothing)'; end if;
  select count(*) into n from public.medication;     insert into pf_echo (k, v) values ('medication rows', n::text);
  if n <> 0 then raise exception 'MEDICATION-RBAC STOP: medication has % rows; expected 0', n; end if;
  select count(*) into n from public.medication_log; insert into pf_echo (k, v) values ('medication_log rows', n::text);
  if n <> 1 then raise exception 'MEDICATION-RBAC STOP: medication_log has % rows; expected 1', n; end if;

  -- 6. The migration stamp is still later than everything applied (CLAUDE.md section 0A rule 3).
  select max(version) into v_max from supabase_migrations.schema_migrations;
  insert into pf_echo (k, v) values ('ledger max / my stamp', v_max || ' / ' || c_my_stamp);
  if v_max >= c_my_stamp then raise exception 'MEDICATION-RBAC STOP: the ledger max % is not earlier than my stamp %', v_max, c_my_stamp; end if;

  -- 7. There are enough real logins to borrow and two real homes to act in. (Same rule the run uses; the 7 no-role staff logins are never in it.)
  select count(*) into v_pool from public.user_profile up
   where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin' and up.id <> '41e48971-5109-4b7f-b81c-02177f6cf06a'
     and exists (select 1 from public.functional_assignment f where lower(f.user_email) = lower(up.email) and f.assigned_role is not null)
     and not exists (select 1 from public.functional_assignment f where lower(f.user_email) = lower(up.email) and f.assigned_role = 'app_manager');
  insert into pf_echo (k, v) values ('borrowable logins (pool)', v_pool::text);
  if v_pool < 5 then raise exception 'MEDICATION-RBAC STOP: only % borrowable logins; need at least 5', v_pool; end if;
  select count(distinct rm.facility_id) into v_homes from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
    join public.facility f on f.id = rm.facility_id and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
   where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false;
  insert into pf_echo (k, v) values ('real homes with an active resident', v_homes::text);
  if v_homes < 2 then raise exception 'MEDICATION-RBAC STOP: only % real home(s) with an active resident; need 2', v_homes; end if;
end $pf$;
