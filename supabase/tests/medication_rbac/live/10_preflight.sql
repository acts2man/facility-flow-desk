-- LIVE DRY RUN, part 1 of 4: pre-flight. READ-ONLY. Every failure here is a planned STOP that happens before any write.
-- Every message that starts "MEDICATION-RBAC STOP:" means the batch refused to go on and changed nothing.
-- This batch is for the state AFTER the overseer portal (PR A, PR B and B2) is applied: it checks that state, then runs ONLY the medication RBAC migration.
do $pf$
declare
  rec record; v_md5 text; v_sha text; bad text := ''; n bigint; v_max text; v_obj text; v_role text; v_pool int; v_homes int;
  c_my_stamp constant text := '20261209160059';
  c_required constant text[] := array['20261203040000', '20261203040100', '20261203120000', '20261203120100', '20261203150000', '20261203155000', '20261203155500', '20261203172000'];   -- overseer portal A, B, B2 and the later lock fixes
begin
  -- 1. The embedded texts are exactly the ones whose hashes were written down (md5 AND sha256), before anything else.
  select count(*) filter (where kind = 'ddl'), count(*) filter (where kind = 'harness') into n, v_homes from rbac_texts;
  if n <> 1 or v_homes <> 3 then raise exception 'MEDICATION-RBAC STOP: expected 1 migration text and 3 harness texts, found % and % (nothing executed)', n, v_homes; end if;
  for rec in select * from rbac_texts order by ord loop
    v_md5 := md5(rec.body); v_sha := encode(sha256(convert_to(rec.body, 'UTF8')), 'hex');
    if v_md5 <> rec.want_md5 or v_sha <> rec.want_sha256 then
      bad := bad || format(E'\n  %s: md5 got %s want %s | sha256 got %s want %s', rec.k, v_md5, rec.want_md5, v_sha, rec.want_sha256);
    end if;
  end loop;
  if bad <> '' then raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH, nothing executed:%', bad; end if;
  insert into pf_echo (k, v) select 'texts hashed (md5 + sha256 both compared in full, ok)', string_agg(k || ' ' || octet_length(convert_to(body, 'UTF8')) || ' B md5 ' || left(md5(body), 8), ' ; ' order by ord) from rbac_texts;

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
     and l.relation in (to_regclass('public.medication'), to_regclass('public.medication_log'), to_regclass('public.functional_assignment'), to_regclass('public.user_facility_access'));
  insert into pf_echo (k, v) values ('other sessions holding or waiting for locks on medication, medication_log, functional_assignment, user_facility_access', n::text);
  if n > 0 then raise exception 'MEDICATION-RBAC STOP: % other session(s) hold or wait for locks on medication, medication_log, functional_assignment or user_facility_access; nothing was changed', n; end if;

  -- 4. The overseer portal IS applied (the objects this migration depends on exist); none of the objects THIS migration creates exists yet.
  select string_agg(o, ', ') into v_obj from unnest(array['public.overseer_can_access_resident(text)', 'public.overseer__is_overseer()', 'public.overseer__role()',
      'public.overseer__my_homes()', 'public.overseer__home_ok(uuid)', 'public.overseer_lock_applies()', 'public.overseer_home_facility_ok(uuid)',
      'public.overseer_home_room_ok(uuid)', 'public.medication_audit_write()', 'public.medication_audit_append_only()']) o where to_regprocedure(o) is null;
  if v_obj is not null then raise exception 'MEDICATION-RBAC STOP: the overseer portal is not applied; these functions are missing: %', v_obj; end if;
  select string_agg(o, ', ') into v_obj from unnest(array['public.medication_audit', 'public.medication_audit_failure']) o where to_regclass(o) is null;
  if v_obj is not null then raise exception 'MEDICATION-RBAC STOP: the overseer portal is not applied; these tables are missing: %', v_obj; end if;
  select string_agg(o, ', ') into v_obj from unnest(array['public.medication_access_level()', 'public.medication__primary_role()', 'public.medication__resident_home_ok(uuid)',
      'public.medication__resident_left(uuid)', 'public.medication_can_log(uuid)', 'public.medication_can_manage(uuid)', 'public.medication_delete_gate()',
      'public.medication_delete_block_logs()']) o where to_regprocedure(o) is not null;
  if v_obj is not null then raise exception 'MEDICATION-RBAC STOP: this migration is already (partly) applied; these functions exist: %', v_obj; end if;
  if to_regnamespace('rbac_t') is not null then raise exception 'MEDICATION-RBAC STOP: schema rbac_t already exists (an earlier run leaked)'; end if;
  -- the overseer lock must be the fail-closed one (migration 20261203155500): true for ANY functional_assignment row with role home_overseer
  if not coalesce((select prosrc like '%home_overseer%' and prosrc not like '%overseer__role%' from pg_proc where oid = 'public.overseer_lock_applies()'::regprocedure), false) then
    raise exception 'MEDICATION-RBAC STOP: public.overseer_lock_applies() is not the fail-closed version (migration 20261203155500)'; end if;

  -- 5. The two tables are exactly what the overseer portal leaves: the open authenticated_all policy and the restrictive overseer lock, the two audit
  --    triggers and nothing else, DELETE granted. (Row counts are reported, not required: the MAR may have been used since 2026-12-02.)
  select string_agg(c.relname || ':' || p.polname || ':' || p.polcmd::text || ':' || case when p.polpermissive then 'P' else 'R' end, ' ' order by c.relname, p.polname) into v_obj
    from pg_policy p join pg_class c on c.oid = p.polrelid where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass);
  insert into pf_echo (k, v) values ('policies on the two tables', v_obj);
  if v_obj is distinct from 'medication:authenticated_all:*:P medication:medication_overseer_home_lock:*:R medication_log:authenticated_all:*:P medication_log:medication_log_overseer_home_lock:*:R' then
    raise exception 'MEDICATION-RBAC STOP: the policies on medication / medication_log are not exactly authenticated_all + the overseer lock (found: %)', v_obj; end if;
  select count(*) into n from pg_policy p where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) and p.polname = 'authenticated_all'
     and pg_get_expr(p.polqual, p.polrelid) = 'true' and pg_get_expr(p.polwithcheck, p.polrelid) = 'true';
  if n <> 2 then raise exception 'MEDICATION-RBAC STOP: authenticated_all is not the open true/true policy on both tables'; end if;
  select string_agg(t.tgname, ' ' order by t.tgname) into v_obj from pg_trigger t where not t.tgisinternal and t.tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass);
  insert into pf_echo (k, v) values ('triggers on the two tables', v_obj);
  if v_obj is distinct from 'trg_medication_audit_write trg_medication_log_audit_write' then raise exception 'MEDICATION-RBAC STOP: the triggers on medication / medication_log are not exactly the two audit triggers (found: %)', v_obj; end if;
  if not (has_table_privilege('authenticated', 'public.medication', 'DELETE') and has_table_privilege('authenticated', 'public.medication_log', 'DELETE'))
     or has_table_privilege('anon', 'public.medication', 'SELECT') or has_table_privilege('anon', 'public.medication_log', 'SELECT') then
    raise exception 'MEDICATION-RBAC STOP: the table privileges are not the expected ones (authenticated has DELETE, anon has nothing)'; end if;
  insert into pf_echo (k, v) values ('authenticated TRUNCATE / REFERENCES / TRIGGER on medication (the migration revokes these)',
    has_table_privilege('authenticated', 'public.medication', 'TRUNCATE')::text || ' / ' || has_table_privilege('authenticated', 'public.medication', 'REFERENCES')::text || ' / ' || has_table_privilege('authenticated', 'public.medication', 'TRIGGER')::text);
  select count(*) into n from public.medication;     insert into pf_echo (k, v) values ('medication rows', n::text);
  select count(*) into n from public.medication_log; insert into pf_echo (k, v) values ('medication_log rows', n::text);

  -- 6. The ledger holds the overseer portal versions, and my stamp is still later than everything applied (CLAUDE.md section 0A rule 3).
  select string_agg(r, ', ') into v_obj from unnest(c_required) r where not exists (select 1 from supabase_migrations.schema_migrations s where s.version = r);
  if v_obj is not null then raise exception 'MEDICATION-RBAC STOP: these overseer portal versions are not in the ledger: %', v_obj; end if;
  select max(version) into v_max from supabase_migrations.schema_migrations;
  insert into pf_echo (k, v) values ('ledger max / my stamp', v_max || ' / ' || c_my_stamp);
  if v_max >= c_my_stamp then raise exception 'MEDICATION-RBAC STOP: the ledger max % is not earlier than my stamp %', v_max, c_my_stamp; end if;

  -- 7. There are enough real logins to borrow and two real homes to act in. (Same rule the run uses; the logins with no functional role are never in it.)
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
