-- LIVE DRY RUN, part 0 of 4: the commit guard and the clocks. NOTHING in this batch is meant to persist.
-- The guard makes "the planned final error never ran" (a cut-off send, a dropped connection) fail the COMMIT instead of committing.
create temp table commit_guard (x int);
create function pg_temp.no_commit() returns trigger language plpgsql as $$
begin raise exception 'COMMIT BLOCKED: the planned final error never ran, so nothing was allowed to commit'; end $$;
create constraint trigger no_commit after insert on commit_guard deferrable initially deferred for each row execute function pg_temp.no_commit();
insert into commit_guard values (1);
-- Fail fast instead of queuing behind someone else's lock (and blocking everyone queued behind us), and never outlive the tool (it gives up at 60 s).
-- NOTE statement_timeout applies to EACH statement of a multi-statement query separately (proved locally on PostgreSQL 16), so the whole run is executed
-- from inside ONE DO block (part 1.5): the DO block is one statement, and this cap then covers all of it.
set local lock_timeout = '3s';
set local statement_timeout = '50s';
create temp table batch_clock as select clock_timestamp() as t0;
create temp table pf_echo (ord serial, k text, v text);
create temp table rbac_texts (k text primary key, ord int not null, kind text not null, body text not null, want_md5 text not null, want_sha256 text not null);
insert into rbac_texts values ('mine', 1, 'ddl', $rbac_t$-- Medication RBAC (PR C): lock public.medication and public.medication_log. DRAFT, pending owner approval; not live until merged.
--
-- BEFORE: each table had ONE policy, authenticated_all (FOR ALL, USING true, WITH CHECK true), plus DELETE/INSERT/SELECT/UPDATE
-- granted to authenticated. Any signed-in login could read, change and delete every resident's medications and administration log.
--
-- WHO CAN DO WHAT (CLAUDE.md section 0B). Owner decisions 2026-12-02 / 2026-12-03.
-- "Held" roles = a login's primary functional role plus its additional_roles, exact token match, no legacy tokens, no normalisation
-- (care_home_staff / care_home_admin / care_home_director get NO access). The login must be active (user_profile.is_active).
--
--   READ medication and medication_log (NOT limited by home, as before):
--     any login that holds an EDIT role (below) or home_admin or caregiver; an Administrator Overseer reads only residents of her own homes
--     (the overseer portal's restrictive policy and public.overseer_can_access_resident). Everyone else: nothing.
--
--   EDIT = executive_director, app_manager, home_director, compliance_manager (Team Lead), resident_services_coordinator, office_manager
--     (primary or additional role), and a platform admin (user_profile.role = 'admin') with NO functional role (the app treats that login as App Manager):
--     insert and update medications and logs, and DELETE (see below).
--   ADMINISTRATOR OVERSEER (home_overseer, primary role only): insert / update medications and logs, only for a resident of her own homes
--     (same rule as migrations 2 and 3 of the overseer portal). She never deletes.
--   HOME ADMIN (home_admin, PRIMARY role only), only for a resident at one of the login's own homes:
--     insert and update medications ("option B", owner decision 2026-12-03) and insert medication logs. No log update, no delete.
--   CAREGIVER (caregiver, PRIMARY role only), only for a resident at one of the login's own homes and who has not left:
--     insert medication logs. No medication insert or update, no log update, no delete.
--   NO ACCESS: placement_agent, accounting_manager unless it also holds an edit role, it_department, any login with no functional role (except
--     the platform admin above), an inactive login, anon.
--
--   "OWN HOME" is decided the way the screen decides (src/lib/AuthContext.jsx, src/lib/limitedResidentView.js), not by the overseer rule:
--     the login's homes = EVERY user_facility_access row whose user_email equals the login's email (no main-type or active filter);
--     the resident's home = the facility of the resident's active assignment (assignment -> bed -> room), else of the LATEST assignment by
--     start_date. A caregiver may not act for a resident who has left (discharged, voluntary_left, evicted, deceased, archived); a home_admin may,
--     exactly as the screen lets home_admin open a former resident at their home. Email is compared case-insensitively (the screen compares exactly).
--
--   medication_log insert / update must name a medication of the SAME resident; an INSERT also needs that medication to be active
--     (status = 'active' or NULL: the mobile MAR tab treats NULL as active). The 1 existing orphan log row is not touched; its medication does not
--     exist, so an UPDATE of it is refused by that tie.
--
--   DELETE is allowed to the EDIT seats only, with two guards that apply to signed-in logins (current_user authenticated / anon) and not to
--     service_role or the table owner, the same pattern as the repo's guard_* triggers:
--       * a statement-level BEFORE DELETE trigger raises a plain error (42501) for any other login, instead of the silent "0 rows" that row security gives;
--       * a medication that has administration logs cannot be deleted (23001): stop it by setting status to 'discontinued'.
--     The audit trigger records who deleted (it reads auth.uid(); the old row is stored).
--
--   Not changed here: the MAR audit triggers, the overseer portal's restrictive policies, service_role (edge functions such as analyze-med-list
--   bypass row security). Also revoked, as a GUARD: TRUNCATE / REFERENCES / TRIGGER from authenticated and anon on both tables (TRUNCATE skips row
--   security and the delete trigger). Read on live 2026-12-09: authenticated already holds only SELECT, INSERT, UPDATE and DELETE and anon holds nothing,
--   so on live today these revokes change nothing; they keep a future default-privilege grant from reopening the tables.
--
-- DEPENDS ON the overseer portal migrations (PR A, PR B, B2 and the later fixes: 20261203040000 .. 20261203172000, in particular 20261203155500 which makes
-- public.overseer_lock_applies() fail closed): public.overseer_can_access_resident(text),
-- the restrictive policy *_overseer_home_lock on both tables (ANDed with the policies below) and the MAR audit triggers. It must be applied AFTER
-- them, and refuses to run otherwise (precondition below). It does not edit any of those files.
--
-- ROLLBACK: supabase/rollbacks/20261212120200_rollback_medication_rbac_policies.sql
-- PROOF: scripts/verify-medication-rbac-sql.sh (throwaway cluster) and supabase/tests/medication_rbac/ (rolled-back live batch).

do $pre$
begin
  if to_regprocedure('public.overseer_can_access_resident(text)') is null then
    raise exception 'medication RBAC needs the overseer portal migrations first (public.overseer_can_access_resident(text) is missing)';
  end if;
  if to_regclass('public.medication') is null or to_regclass('public.medication_log') is null then
    raise exception 'public.medication / public.medication_log not found';
  end if;
  if to_regclass('public.user_profile') is null or to_regclass('public.functional_assignment') is null or to_regclass('public.user_facility_access') is null
     or to_regclass('public.assignment') is null or to_regclass('public.bed') is null or to_regclass('public.room') is null or to_regclass('public.resident') is null then
    raise exception 'medication RBAC needs user_profile, functional_assignment, user_facility_access, assignment, bed, room and resident';
  end if;
end $pre$;

-- ── 1. one question, asked by every policy: what level does this login have? ──
-- Returns 'edit', 'view' or NULL. SECURITY DEFINER because user_profile / functional_assignment are not readable by every login the same
-- way; it reads auth.uid() only, so a caller cannot ask about anyone else.
create or replace function public.medication_access_level() returns text
language sql stable security definer set search_path = public as $$
  with me as (
    select up.email, up.role
    from public.user_profile up
    where up.id = auth.uid() and coalesce(up.is_active, false)
    limit 1
  ), fa as (
    select f.assigned_role, f.additional_roles
    from me join public.functional_assignment f on lower(f.user_email) = lower(me.email)
  ), held as (
    select assigned_role as r from fa where assigned_role is not null
    union
    select ar from fa, jsonb_array_elements_text(
      case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar
  )
  select case
    when exists (select 1 from held where r = any (array['executive_director', 'app_manager', 'home_director', 'compliance_manager',
                                                          'resident_services_coordinator', 'office_manager'])) then 'edit'
    when exists (select 1 from me) and not exists (select 1 from fa where assigned_role is not null)
         and (select role from me) = 'admin' then 'edit'
    when exists (select 1 from held where r = any (array['home_admin', 'caregiver'])) then 'view'
  end
$$;
revoke all on function public.medication_access_level() from public;
revoke all on function public.medication_access_level() from anon;
grant execute on function public.medication_access_level() to authenticated, service_role;

-- ── 2. the screen's home rules, for home_admin and caregiver ──
-- The login's PRIMARY functional role (the screen gates on it; additional roles do not count here), exact token, active login only.
create or replace function public.medication__primary_role() returns text
language sql stable security definer set search_path = public as $$
  select f.assigned_role
  from public.user_profile up
  join public.functional_assignment f on lower(f.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by f.created_at limit 1
$$;
revoke all on function public.medication__primary_role() from public, anon, authenticated;

-- Is this resident at one of the caller's own homes, the way the screen decides it (residentHomeId + allowedFacilityIds).
create or replace function public.medication__resident_home_ok(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with me as (
    select up.email from public.user_profile up where up.id = auth.uid() and coalesce(up.is_active, false)
  ), mine as (
    select u.facility_id from public.user_facility_access u join me on lower(u.user_email) = lower(me.email) where u.facility_id is not null
  ), a as (
    select rm.facility_id, x.status, x.start_date
    from public.assignment x
    left join public.bed b on b.id = x.bed_id
    left join public.room rm on rm.id = b.room_id
    where x.resident_id = p_resident
  )
  select exists (select 1 from a where a.status = 'active' and a.facility_id in (select facility_id from mine))
      or (not exists (select 1 from a where a.status = 'active')
          and coalesce((select l.facility_id from (select facility_id from a order by start_date desc nulls last limit 1) l)
                       in (select facility_id from mine), false))
$$;
revoke all on function public.medication__resident_home_ok(uuid) from public, anon, authenticated;

-- A resident who has left: the terminal statuses of RESIDENT_STATUSES in src/lib/residentStatus.js (isInactiveResident).
create or replace function public.medication__resident_left(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.status in ('discharged', 'voluntary_left', 'evicted', 'deceased', 'archived') from public.resident r where r.id = p_resident), false)
$$;
revoke all on function public.medication__resident_left(uuid) from public, anon, authenticated;

-- May the caller INSERT a medication_log row for this resident? Primary role caregiver (not for a resident who has left) or home_admin, own home.
create or replace function public.medication_can_log(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(case public.medication__primary_role()
    when 'home_admin' then public.medication__resident_home_ok(p_resident)
    when 'caregiver' then public.medication__resident_home_ok(p_resident) and not public.medication__resident_left(p_resident)
    else false end, false)
$$;
revoke all on function public.medication_can_log(uuid) from public;
revoke all on function public.medication_can_log(uuid) from anon;
grant execute on function public.medication_can_log(uuid) to authenticated, service_role;

-- May the caller INSERT or UPDATE a medication row for this resident? Primary role home_admin, own home (option B, owner decision 2026-12-03).
create or replace function public.medication_can_manage(p_resident uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.medication__primary_role() = 'home_admin' and public.medication__resident_home_ok(p_resident), false)
$$;
revoke all on function public.medication_can_manage(uuid) from public;
revoke all on function public.medication_can_manage(uuid) from anon;
grant execute on function public.medication_can_manage(uuid) to authenticated, service_role;

-- ── 3. replace the open policy with one policy per command ──
drop policy if exists authenticated_all on public.medication;
drop policy if exists authenticated_all on public.medication_log;

drop policy if exists medication_select on public.medication;
create policy medication_select on public.medication for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_insert on public.medication;
create policy medication_insert on public.medication for insert to authenticated
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
              or public.medication_can_manage(resident_id));

drop policy if exists medication_update on public.medication;
create policy medication_update on public.medication for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
         or public.medication_can_manage(resident_id))
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
              or public.medication_can_manage(resident_id));

drop policy if exists medication_delete on public.medication;
create policy medication_delete on public.medication for delete to authenticated
  using ((select public.medication_access_level()) = 'edit');

drop policy if exists medication_log_select on public.medication_log;
create policy medication_log_select on public.medication_log for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_log_insert on public.medication_log;
create policy medication_log_insert on public.medication_log for insert to authenticated
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text)
     or public.medication_can_log(resident_id))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id
                  and (m.status = 'active' or m.status is null)));

drop policy if exists medication_log_update on public.medication_log;
create policy medication_log_update on public.medication_log for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id));

drop policy if exists medication_log_delete on public.medication_log;
create policy medication_log_delete on public.medication_log for delete to authenticated
  using ((select public.medication_access_level()) = 'edit');

-- ── 4. delete guards (signed-in logins only; service_role and the owner pass through) ──
-- (a) a plain, hard error instead of row security's silent "0 rows". A statement-level BEFORE trigger fires once per statement even when row
--     security hides every row, which a row-level trigger would not. The role names are the CRM's own labels (ROLE_LABELS / roleDisplayName in
--     src/lib/permissions.js); src/lib/__tests__/medicationRbac.test.js fails if they drift.
create or replace function public.medication_delete_gate() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and coalesce((select public.medication_access_level()), '') <> 'edit' then
    raise exception 'Only an Executive Director, App Manager, Home Director, Team Lead, Resident Services Coordinator or Office Manager can delete a medication or an administration log. To stop a medication, set its status to Discontinued.'
      using errcode = '42501';
  end if;
  return null;
end $$;
revoke all on function public.medication_delete_gate() from public, anon;

-- (b) a medication that has administration logs is stopped, not deleted.
create or replace function public.medication_delete_block_logs() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and exists (select 1 from public.medication_log l where l.medication_id = old.id) then
    raise exception 'This medication has administration logs, so it cannot be deleted. Set its status to Discontinued to stop it.'
      using errcode = '23001';
  end if;
  return old;
end $$;
revoke all on function public.medication_delete_block_logs() from public, anon;

drop trigger if exists trg_medication_delete_gate on public.medication;
create trigger trg_medication_delete_gate before delete on public.medication
  for each statement execute function public.medication_delete_gate();
drop trigger if exists trg_medication_log_delete_gate on public.medication_log;
create trigger trg_medication_log_delete_gate before delete on public.medication_log
  for each statement execute function public.medication_delete_gate();
drop trigger if exists trg_medication_delete_block_logs on public.medication;
create trigger trg_medication_delete_block_logs before delete on public.medication
  for each row execute function public.medication_delete_block_logs();

-- ── 5. table privileges ──
-- Row security still decides every row; these say what a signed-in login may ATTEMPT. TRUNCATE skips row security and the delete triggers,
-- so no client role keeps it. Nothing here widens anything: SELECT/INSERT/UPDATE/DELETE were already granted to authenticated, and the
-- three revoked privileges were already absent on live (2026-12-09): this is a guard, not a change.
revoke all on public.medication from anon;
revoke all on public.medication_log from anon;
revoke truncate, references, trigger on public.medication from authenticated;
revoke truncate, references, trigger on public.medication_log from authenticated;
grant select, insert, update, delete on public.medication to authenticated;
grant select, insert, update, delete on public.medication_log to authenticated;

notify pgrst, 'reload schema';
$rbac_t$, '0a16ca4854c081f91f00283757cee949', 'b3ff6b92adff84ba87f1035927cb6157086e0cd32b5c8ad27d976d4f7ed41a84');
insert into rbac_texts values ('preflight', 2, 'harness', $rbac_t$-- LIVE DRY RUN, part 1 of 4: pre-flight. READ-ONLY. Every failure here is a planned STOP that happens before any write.
-- Every message that starts "MEDICATION-RBAC STOP:" means the batch refused to go on and changed nothing.
-- This batch is for the state AFTER the overseer portal (PR A, PR B and B2) is applied: it checks that state, then runs ONLY the medication RBAC migration.
do $pf$
declare
  rec record; v_md5 text; v_sha text; bad text := ''; n bigint; v_max text; v_obj text; v_role text; v_pool int; v_homes int;
  c_my_stamp constant text := '20261212120200';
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
$rbac_t$, '784950548edb528ac764cebb37d8f790', '60b6b77d8c1a4242159dff1b1e61b9611a054a63cf5319c15dd04080627af614');
insert into rbac_texts values ('scaffold', 3, 'harness', $rbac_t$-- LIVE DRY RUN, part 2 of 4: scaffolding. Creates ONLY new objects in a new schema (rbac_t); rolled back with everything else.
-- Same battery as supabase/tests/medication_rbac/20_battery.sql (cases 1-25; 26-27 need a resident who has left and run only on the throwaway cluster),
-- but every id comes from rbac_t.meta, so it acts on REAL residents. The functions marked "shared" are copied from the local proof files by
-- supabase/tests/medication_rbac/live/gen_scaffold.py and compared with them again by rehearse_local.sh, so the two cannot drift.
create schema rbac_t;
grant usage on schema rbac_t to public;
create table rbac_t.meta (k text primary key, v text);
create table rbac_t.pool (ord int primary key, uid uuid not null, email text not null);
create table rbac_t.seat (ord int primary key, label text unique not null, dbrole text not null, prim text, adds jsonb, pass int, uid uuid, email text, home text, note text);
create table rbac_t.res (state text, ord int, label text, case_ord int, case_name text, outcome text, primary key (state, ord, case_ord));
create table rbac_t.log (ord serial, what text, n bigint);
-- The run stores its report here; the BOOTSTRAP raises it from the top level, so the error carries no copy of the statement that produced it.
create temp table rbac_report (txt text);

-- A SOFT deadline well inside the hard caps (statement_timeout 50 s; the tool gives up at 60 s): stop cleanly instead of being cut off.
create function rbac_t.check_deadline(p_where text) returns void language plpgsql as $$
declare started timestamptz := (select t0 from pg_temp.batch_clock); secs numeric;
begin
  secs := extract(epoch from clock_timestamp() - started);
  if secs > 40 then raise exception 'MEDICATION-RBAC STOP: deadline - % s elapsed at "%" (soft limit 40 s; hard statement cap 50 s; the tool gives up at 60 s)', round(secs, 1), p_where; end if;
end $$;

-- shared: m, try, cases, abbr, expected_tokens, token_string, check_expected, try_msg, as_seat, audit_check
create function rbac_t.m(p_k text) returns text language sql stable as $$ select v from rbac_t.meta where k = p_k $$;

create function rbac_t.try(p_sql text, p_kind text) returns text
language plpgsql as $$
declare v text; n bigint;
begin
  begin
    if p_kind = 'count' then
      execute p_sql into n; v := 'rows=' || n;
    else
      execute p_sql; get diagnostics n = row_count;
      v := case p_kind when 'ins' then 'ok' else 'n=' || n end;
      raise exception 'rollback this attempt' using errcode = 'P0099';
    end if;
  exception
    when sqlstate 'P0099' then null;
    when others then v := 'refused(' || sqlstate || ')';
  end;
  return v;
end $$;

create function rbac_t.cases() returns table (case_ord int, case_name text, kind text, sql text) language plpgsql stable as $$
declare r1 text := rbac_t.m('r1'); r2 text := rbac_t.m('r2'); r3 text := rbac_t.m('r3'); r4 text := rbac_t.m('r4');
        m1 text := rbac_t.m('m1'); m2 text := rbac_t.m('m2'); m3 text := rbac_t.m('m3'); m4 text := rbac_t.m('m4'); m5 text := rbac_t.m('m5'); m6 text := rbac_t.m('m6');
        l1 text := rbac_t.m('l1'); l2 text := rbac_t.m('l2'); lo text := rbac_t.m('lo'); om text := rbac_t.m('orphan_med');
begin
  return query select * from (values
    (1,  'M.sel',        'count', format('select count(*) from public.medication where id in (%L, %L, %L, %L, %L)', m1, m2, m3, m4, m5)),
    (2,  'M.ins_r1',     'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r1)),
    (3,  'M.ins_r2',     'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r2)),
    (4,  'M.ins_r3',     'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r3)),
    (5,  'M.upd_r1',     'dml',   format('update public.medication set dosage = ''x'' where id = %L', m1)),
    (6,  'M.upd_r2',     'dml',   format('update public.medication set dosage = ''x'' where id = %L', m2)),
    (7,  'M.stop_r1',    'dml',   format('update public.medication set status = ''discontinued'' where id = %L', m1)),
    (8,  'M.move_r1_r2', 'dml',   format('update public.medication set resident_id = %L where id = %L', r2, m1)),
    (9,  'M.del_r1',     'dml',   format('delete from public.medication where id = %L', m1)),
    (10, 'M.del_r2',     'dml',   format('delete from public.medication where id = %L', m2)),
    (11, 'L.sel',        'count', format('select count(*) from public.medication_log where id in (%L, %L, %L)', l1, l2, lo)),
    (12, 'L.ins_r1',     'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m1, r1)),
    (13, 'L.ins_r2',     'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m2, r2)),
    (14, 'L.ins_mism',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m1, r2)),
    (15, 'L.ins_orph',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', om, r1)),
    (16, 'L.upd_r1',     'dml',   format('update public.medication_log set notes = ''x'' where id = %L', l1)),
    (17, 'L.upd_r2',     'dml',   format('update public.medication_log set notes = ''x'' where id = %L', l2)),
    (18, 'L.upd_orph',   'dml',   format('update public.medication_log set notes = ''x'' where id = %L', lo)),
    (19, 'L.move_mism',  'dml',   format('update public.medication_log set resident_id = %L where id = %L', r2, l1)),
    (20, 'L.del_r1',     'dml',   format('delete from public.medication_log where id = %L', l1)),
    (21, 'L.del_r2',     'dml',   format('delete from public.medication_log where id = %L', l2)),
    (22, 'L.sel_all',    'count', 'select count(*) from (select 1 from public.medication_log limit 99) s'),
    (23, 'M.del_r3',     'dml',   format('delete from public.medication where id = %L', m3)),
    (24, 'L.ins_disc',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m4, r1)),
    (25, 'L.ins_null',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m5, r1)),
    (26, 'M.ins_former', 'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r4)),
    (27, 'L.ins_former', 'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m6, r4))
  ) t(case_ord, case_name, kind, sql) where t.case_ord <= coalesce(nullif(current_setting('rbac.max_case', true), '')::int, 99);
end $$;

create function rbac_t.abbr(p_outcome text) returns text language sql immutable as $$
  select case when p_outcome = 'refused(42501)' then 'X' when p_outcome = 'refused(23001)' then 'B' when p_outcome like 'refused(%' then 'X' || substr(p_outcome, 9, 5)
              when p_outcome like 'rows=%' then 'r' || substr(p_outcome, 6) when p_outcome like 'n=%' then 'n' || substr(p_outcome, 3) else p_outcome end $$;

create function rbac_t.expected_tokens(p_label text) returns text[] language sql immutable as $$
  select string_to_array(case p_label
    when 'exec' then 'EDIT' when 'appmgr' then 'EDIT' when 'homedir' then 'EDIT' when 'teamlead' then 'EDIT' when 'rsc' then 'EDIT' when 'office' then 'EDIT'
    when 'padmin' then 'EDIT' when 'borrow_edit' then 'EDIT' when 'mixed' then 'EDIT'
    when 'overseerA' then 'OVA' when 'overseerB' then 'OVB' when 'homeadminA' then 'HAA' when 'homeadminB' then 'HAB'
    when 'caregiverA' then 'CGA' when 'caregiverB' then 'CGB' when 'caregiver_nohome' then 'CG0' when 'borrow_view' then 'CG0'
    when 'placement' then 'NONE' when 'acctmgr' then 'NONE' when 'it' then 'NONE' when 'nofunc' then 'NONE' when 'legacy' then 'NONE' when 'inactive' then 'NONE'
    when 'overseer_inactive' then 'NONE' when 'overseer_multi' then 'LOCKED'
    when 'anon' then 'ANON' when 'service_role' then 'SVC' end, ' ') $$;

create function rbac_t.token_string(p_group text) returns text language sql immutable as $$
  select case p_group
    --       1  2  3  4  5  6  7  8  9  10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27
    when 'EDIT' then 'r5 ok ok ok n1 n1 n1 n1 B  B  r3 ok ok X  X  n1 n1 X  X  n1 n1 -  n1 X  ok ok ok'
    when 'OVA'  then 'r3 ok X  X  n1 n0 n1 X  X  X  r2 ok X  X  X  n1 n0 X  X  X  X  -  X  X  ok X  X'
    when 'OVB'  then 'r1 X  ok X  n0 n1 n0 n0 X  X  r1 X  ok X  X  n0 n1 n0 n0 X  X  -  X  X  X  X  X'
    when 'HAA'  then 'r5 ok X  X  n1 n0 n1 X  X  X  r3 ok X  X  X  n0 n0 n0 n0 X  X  -  X  X  ok ok ok'
    when 'HAB'  then 'r5 X  ok X  n0 n1 n0 n0 X  X  r3 X  ok X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    when 'CGA'  then 'r5 X  X  X  n0 n0 n0 n0 X  X  r3 ok X  X  X  n0 n0 n0 n0 X  X  -  X  X  ok X  X'
    when 'CGB'  then 'r5 X  X  X  n0 n0 n0 n0 X  X  r3 X  ok X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    when 'CG0'  then 'r5 X  X  X  n0 n0 n0 n0 X  X  r3 X  X  X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    when 'NONE' then 'r0 X  X  X  n0 n0 n0 n0 X  X  r0 X  X  X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    -- an edit-level login that ALSO holds a home_overseer row: the fail-closed restrictive lock hides every row from her and refuses every write; a delete matches 0 rows (the gate lets her through, she is edit level)
    when 'LOCKED' then 'r0 X  X  X  n0 n0 n0 n0 n0 n0 r0 X  X  X  X  n0 n0 n0 n0 n0 n0 -  n0 X  X  X  X'
    when 'ANON' then 'X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  -  X  X  X  X  X'
    when 'SVC'  then 'r5 ok ok ok n1 n1 n1 n1 n1 n1 r3 ok ok ok ok n1 n1 n1 n1 n1 n1 -  n1 ok ok ok ok'
  end $$;

create function rbac_t.check_expected(p_state text) returns setof text language plpgsql stable as $$
declare rec record; n int := 0; bad int := 0; shown int := 0; toks text[];
begin
  for rec in select r.label, r.case_ord, r.case_name, rbac_t.abbr(r.outcome) got, r.outcome from rbac_t.res r where r.state = p_state order by r.ord, r.case_ord loop
    toks := string_to_array(regexp_replace(rbac_t.token_string((rbac_t.expected_tokens(rec.label))[1]), '\s+', ' ', 'g'), ' ');
    if toks[rec.case_ord] is null or toks[rec.case_ord] = '-' then continue; end if;
    n := n + 1;
    if toks[rec.case_ord] <> rec.got then
      bad := bad + 1;
      if shown < 12 then shown := shown + 1; return next format('  MISMATCH %-16s case %-2s %-13s expected %-4s got %s (%s)', rec.label, rec.case_ord, rec.case_name, toks[rec.case_ord], rec.got, rec.outcome); end if;
    end if;
  end loop;
  return next format('EXPECTATIONS in %s: %s cells asserted, %s mismatches', p_state, n, bad);
end $$;

create function rbac_t.try_msg(p_sql text) returns text language plpgsql as $$
declare v text; n bigint;
begin
  begin
    execute p_sql; get diagnostics n = row_count; v := 'ok n=' || n;
    raise exception 'rollback this attempt' using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then null;
    when others then v := sqlstate || '|' || sqlerrm;
  end;
  return v;
end $$;

create function rbac_t.as_seat(p_label text, p_sql text) returns text language plpgsql as $$
declare s record; v text;
begin
  select * into s from rbac_t.seat where label = p_label;
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
  execute format('set local role %I', s.dbrole);
  v := rbac_t.try_msg(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create function rbac_t.audit_check() returns setof text language plpgsql as $$
declare
  r1 uuid := rbac_t.m('r1')::uuid;
  u_exec uuid := (select uid from rbac_t.seat where label = 'exec');
  u_a uuid := (select uid from rbac_t.seat where label = 'overseerA');
  u_cg uuid := (select uid from rbac_t.seat where label = 'caregiverA');
  u_ha uuid := (select uid from rbac_t.seat where label = 'homeadminA');
  x uuid; y uuid; z uuid; w uuid; v uuid; u uuid; ids uuid[]; n0 bigint; n1 bigint; rec record; v1 text; v2 text; v3 text; v4 text; pass int := 0; fail int := 0;
begin
  if to_regclass('public.medication_audit') is null then return next 'AUDIT: medication_audit table is absent in this state'; return; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication (resident_id, medication_name, status) values (r1, 'audit-exec', 'active') returning id into x;
  update public.medication set dosage = 'y' where id = x;
  insert into public.medication_log (medication_id, resident_id, status) values (x, r1, 'given') returning id into y;
  update public.medication_log set notes = 'y' where id = y;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication (resident_id, medication_name, status) values (r1, 'audit-overseerA', 'active') returning id into z;
  insert into public.medication_log (medication_id, resident_id, status) values (z, r1, 'given') returning id into w;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_cg, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication_log (medication_id, resident_id, status) values (x, r1, 'given') returning id into v;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_ha, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication (resident_id, medication_name, status) values (r1, 'audit-homeadminA', 'active') returning id into u;
  update public.medication set dosage = 'y' where id = u;
  reset role;

  ids := array[x, y, z, w, v, u, '00000000-0000-0000-0000-0000000000f0'::uuid];
  -- Refused deletes leave NO audit row: overseer A deletes a log, the caregiver deletes a log, the executive deletes a medication that has logs.
  select count(*) into n0 from public.medication_audit where row_id = any (ids);
  perform set_config('request.jwt.claims', json_build_object('sub', u_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v1 := rbac_t.try(format('delete from public.medication_log where id = %L', w), 'dml');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u_cg, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v2 := rbac_t.try(format('delete from public.medication_log where id = %L', v), 'dml');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v3 := rbac_t.try(format('delete from public.medication where id = %L', z), 'dml');
  reset role;
  select count(*) into n1 from public.medication_audit where row_id = any (ids);
  return next format('AUDIT: refused deletes -> overseer A: %s ; caregiver: %s ; executive (medication has a log): %s ; audit rows before=%s after=%s (%s)', v1, v2, v3, n0, n1, case when n0 = n1 then 'no row written' else 'ROW WRITTEN' end);
  if v1 = 'refused(42501)' and v2 = 'refused(42501)' and v3 = 'refused(23001)' and n0 = n1 then pass := pass + 1; return next 'AUDIT PASS: the three refusals have the expected codes and wrote nothing'; else fail := fail + 1; return next 'AUDIT FAIL: refused deletes'; end if;

  -- The executive CAN delete: logs first, then the medications (x had two logs, z had one, u none). Every delete is recorded under the executive's login.
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  delete from public.medication_log where id in (y, v, w);
  delete from public.medication where id in (x, z, u);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  return next (select format('AUDIT: rows of this check by action: insert=%s update=%s delete=%s ; by real login: exec=%s overseerA=%s caregiverA=%s homeadminA=%s none=%s', count(*) filter (where action = 'insert'),
      count(*) filter (where action = 'update'), count(*) filter (where action = 'delete'), count(*) filter (where real_actor_id = u_exec), count(*) filter (where real_actor_id = u_a),
      count(*) filter (where real_actor_id = u_cg), count(*) filter (where real_actor_id = u_ha), count(*) filter (where real_actor_id is null)) from public.medication_audit where row_id = any (ids));
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and real_actor_id = u_exec) = 6 and (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and real_actor_id is null) = 0 then
    pass := pass + 1; return next 'AUDIT PASS: all 6 deletes carry the executive''s real login (and the old row)';
  else fail := fail + 1; return next 'AUDIT FAIL: delete attribution'; end if;
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and old_row is not null) = 6 then pass := pass + 1; return next 'AUDIT PASS: every delete stored the old row';
  else fail := fail + 1; return next 'AUDIT FAIL: old_row missing on a delete'; end if;
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'insert' and real_actor_id = u_cg) = 1 and (select count(*) from public.medication_audit where row_id = any (ids) and real_actor_id = u_ha) = 2 then
    pass := pass + 1; return next 'AUDIT PASS: the caregiver''s log insert and the home admin''s insert + update carry their own logins';
  else fail := fail + 1; return next 'AUDIT FAIL: caregiver / home admin attribution'; end if;

  -- The owner/service path still records a delete with no login (claims cleared).
  perform set_config('request.jwt.claims', '', true);
  insert into public.medication (id, resident_id, medication_name, status) values ('00000000-0000-0000-0000-0000000000f0', r1, 'audit-owner', 'active');
  delete from public.medication where id = '00000000-0000-0000-0000-0000000000f0';
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and real_actor_id is null) = 1 then pass := pass + 1; return next 'AUDIT PASS: an owner-side delete is recorded with no login';
  else fail := fail + 1; return next 'AUDIT FAIL: owner-side delete'; end if;

  return next format('AUDIT: audit rows are append-only: update by owner -> %s', rbac_t.try('update public.medication_audit set old_row = null', 'dml'));
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v4 := rbac_t.try('delete from public.medication_audit', 'dml');
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return next format('AUDIT: audit rows cannot be deleted by a signed-in login -> %s', v4);
  if to_regclass('public.medication_audit_failure') is not null then
    return next format('AUDIT: audit write failures recorded = %s', (select count(*) from public.medication_audit_failure));
  end if;
  return next format('AUDIT: triggers present on medication tables = %s', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where not t.tgisinternal and c.relname in ('medication', 'medication_log') and t.tgname like 'trg_%audit_write'));
  return next format('AUDIT CHECKS: %s passed, %s failed', pass, fail);
end $$;

-- Gives the pass's seats their test roles by relabelling the borrowed logins (the main chat's harness does the same). Runs as the OWNER role.
-- Writes: delete + insert on functional_assignment for the borrowed logins; delete + insert on user_facility_access (a test home row for each seat that has one).
-- Nothing on user_profile.
create function rbac_t.relabel(p_labels text[]) returns text language plpgsql as $$
declare d1 bigint; d2 bigint; i1 bigint; i2 bigint; f1 uuid := rbac_t.m('f1')::uuid; f2 uuid := rbac_t.m('f2')::uuid;
begin
  if current_user in ('authenticated', 'anon') then raise exception 'MEDICATION-RBAC STOP: relabel must run as the owner role, not %', current_user; end if;
  delete from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool);
  get diagnostics d1 = row_count;
  -- a borrowed login's REAL home access must not leak into a test seat
  delete from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool);
  get diagnostics d2 = row_count;
  insert into public.functional_assignment (user_email, assigned_role, additional_roles)
    select email, prim, adds from rbac_t.seat where label = any (p_labels) and dbrole = 'authenticated' and prim is not null;
  get diagnostics i1 = row_count;
  insert into public.user_facility_access (user_id, user_email, facility_id)
    select uid, email, case home when 'f1' then f1 else f2 end from rbac_t.seat where label = any (p_labels) and dbrole = 'authenticated' and home is not null;
  get diagnostics i2 = row_count;
  insert into rbac_t.log (what, n) values ('functional_assignment rows deleted (real rows of the borrowed logins)', d1), ('user_facility_access rows deleted', d2),
     ('functional_assignment rows inserted (test roles)', i1), ('user_facility_access rows inserted (test homes)', i2);
  return format('relabel %s: fa -%s +%s, ufa -%s +%s', p_labels, d1, i1, d2, i2);
end $$;

create function rbac_t.run_state(p_state text, p_pass int) returns int language plpgsql as $$
declare s record; c record; v text; n int := 0;
begin
  for s in select * from rbac_t.seat where pass = p_pass order by ord loop
    for c in select * from rbac_t.cases() order by case_ord loop
      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
      execute format('set local role %I', s.dbrole);
      v := rbac_t.try(c.sql, c.kind);
      reset role;
      perform set_config('request.jwt.claims', '', true);           -- no seat's identity may leak into the next owner-role statement
      insert into rbac_t.res values (p_state, s.ord, s.label, c.case_ord, c.case_name, v);
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- One line per distinct pattern of outcomes; seats with the same pattern share a line.
create function rbac_t.matrix(p_state text) returns setof text language sql stable as $$
  with abbr as (select ord, label, case_ord, rbac_t.abbr(outcome) a from rbac_t.res where state = p_state),
  rws as (select ord, label, string_agg(format('%-4s', a), '' order by case_ord) r from abbr group by ord, label)
  select line from (
    select 0 as k, format('%s <= seats', string_agg(format('%-4s', case_ord), '' order by case_ord)) as line from (select distinct case_ord from abbr) h
    union all
    select min(ord), format('%s <= %s', r, string_agg(label, ', ' order by ord)) from rws group by r
  ) m order by k
$$;

create function rbac_t.legend() returns text language sql stable as $$
  select string_agg(case_ord || '=' || case_name, '  ' order by case_ord) from (select distinct case_ord, case_name from rbac_t.res) x $$;

create function rbac_t.cmd_of(p_case text) returns text language sql immutable as $$
  select case when p_case ~ '\.sel' then 'SELECT' when p_case ~ '\.ins' then 'INSERT' when p_case ~ '\.del' then 'DELETE' else 'UPDATE' end $$;

-- Seats with the same pattern share one line. For each (table, command) pair: CHG when ANY of its cases differs between the two states. (L.sel_all is shown in the matrix only.)
create function rbac_t.grid(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, a.label, case when a.case_name like 'M.%' then 'M' else 'L' end || '.' || rbac_t.cmd_of(a.case_name) g, (a.outcome is distinct from b.outcome) ch
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a and a.case_name <> 'L.sel_all'),
  p as (select ord, label, g, bool_or(ch) ch from j group by 1, 2, 3),
  pat as (select ord, label, format('%-7s%-7s%-7s%-7s%-7s%-7s%-7s%-7s %s',
      max(case when g = 'M.SELECT' then case when ch then 'CHG' else '.' end end), max(case when g = 'M.INSERT' then case when ch then 'CHG' else '.' end end),
      max(case when g = 'M.UPDATE' then case when ch then 'CHG' else '.' end end), max(case when g = 'M.DELETE' then case when ch then 'CHG' else '.' end end),
      max(case when g = 'L.SELECT' then case when ch then 'CHG' else '.' end end), max(case when g = 'L.INSERT' then case when ch then 'CHG' else '.' end end),
      max(case when g = 'L.UPDATE' then case when ch then 'CHG' else '.' end end), max(case when g = 'L.DELETE' then case when ch then 'CHG' else '.' end end),
      count(*) filter (where ch)) r from p group by ord, label)
  select line from (
    select 0 as k, format('%-7s%-7s%-7s%-7s%-7s%-7s%-7s%-7s %s', 'M.SEL', 'M.INS', 'M.UPD', 'M.DEL', 'L.SEL', 'L.INS', 'L.UPD', 'L.DEL', 'n <= seats') as line
    union all
    select min(ord), r || ' <= ' || string_agg(label, ', ' order by ord) from pat group by r
  ) x order by k
$$;

create function rbac_t.totals(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, case when a.case_name like 'M.%' then 'M' else 'L' end || '.' || rbac_t.cmd_of(a.case_name) g, (a.outcome is distinct from b.outcome) ch
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a and a.case_name <> 'L.sel_all'),
  p as (select ord, g, bool_or(ch) ch from j group by 1, 2)
  select format('seats=%s  (seat,table,command) pairs=%s  pairs changed=%s  cases compared=%s  cases changed=%s',
    (select count(distinct ord) from j), (select count(*) from p), (select count(*) from p where ch), (select count(*) from j), (select count(*) from j where ch))
  union all
  select format('pairs changed by command: %s', (select string_agg(g || '=' || c, '  ' order by g) from (select split_part(g, '.', 2) g, count(*) c from p where ch group by 1) q(g, c)))
$$;
$rbac_t$, '64bedc6e96156100b86e006d22c55ff9', '795dfe333427c6b5e56861302e6006bb87d146fc624ec8e6347988f7dff60405');
insert into rbac_texts values ('run', 4, 'harness', $rbac_t$-- LIVE DRY RUN, part 3 of 4: the run. Always ends in ONE planned error (SQLSTATE P0777) whose text starts
--   "MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)".
-- This text does NOT raise the error itself: it stores the report in rbac_report and the bootstrap raises it (a short error context).
-- Any other ending means something stopped it; every ending rolls the whole batch back (see the commit guard in part 0).
-- It runs AFTER the overseer portal (PR A, PR B, B2) is applied: state S0 is production as it then is; the only DDL is the medication RBAC migration.
do $run$
declare
  pool_ids uuid[]; pool_em text[]; npool int; nlogin int; npass int; i int; p int; nrun int; rec record;
  f1 uuid; f2 uuid; hn1 text; hn2 text; r1 uuid; r2 uuid; r3 uuid; r3_kind text;
  rep text := ''; v text; q text; rq text; qs int; qe int; p15 int; ln int;
begin
  perform set_config('rbac.max_case', '25', true);      -- cases 26-27 need a resident who has left; they run only on the throwaway cluster
  -- A. Read-only: who to borrow, which two homes, which residents. (The logins with no functional role are NOT in the pool.)
  select array_agg(id order by created_at, id), array_agg(email order by created_at, id) into pool_ids, pool_em from (
    select up.id, up.email, up.created_at from public.user_profile up
     where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin' and up.id <> '41e48971-5109-4b7f-b81c-02177f6cf06a'
       and exists (select 1 from public.functional_assignment f where lower(f.user_email) = lower(up.email) and f.assigned_role is not null)
       and not exists (select 1 from public.functional_assignment f where lower(f.user_email) = lower(up.email) and f.assigned_role = 'app_manager')) s;
  npool := coalesce(cardinality(pool_ids), 0);
  if npool < 5 then raise exception 'MEDICATION-RBAC STOP: only % borrowable logins', npool; end if;

  select facility_id, home_number into f1, hn1 from (
    select distinct rm.facility_id, f.home_number from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
     where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false) h order by home_number::int asc limit 1;
  select facility_id, home_number into f2, hn2 from (
    select distinct rm.facility_id, f.home_number from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
     where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false) h order by home_number::int desc limit 1;
  if f1 is null or f2 is null or f1 = f2 then raise exception 'MEDICATION-RBAC STOP: could not find two different real homes with an active resident'; end if;
  -- r1 / r2: a real resident with exactly ONE assignment row (an active one) in home f1 / f2, so the screen's "active assignment, else latest" rule has one answer
  select r.id into r1 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f1 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
     and (select count(*) from public.assignment a2 where a2.resident_id = r.id) = 1 order by r.id limit 1;
  select r.id into r2 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f2 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
     and (select count(*) from public.assignment a2 where a2.resident_id = r.id) = 1 order by r.id limit 1;
  -- r3: a REAL resident with no assignment at all (any status), else a random id (medication.resident_id has no foreign key)
  select r.id into r3 from public.resident r where not exists (select 1 from public.assignment a where a.resident_id = r.id) order by r.id limit 1;
  r3_kind := case when r3 is null then 'random id (no real resident without an assignment found)' else 'real resident with no assignment at all' end;
  if r3 is null then r3 := gen_random_uuid(); end if;
  if r1 is null or r2 is null then raise exception 'MEDICATION-RBAC STOP: no active resident with a single assignment found in each of the two homes'; end if;

  insert into rbac_t.meta values ('f1', f1::text), ('f2', f2::text), ('r1', r1::text), ('r2', r2::text), ('r3', r3::text),
    ('m1', gen_random_uuid()::text), ('m2', gen_random_uuid()::text), ('m3', gen_random_uuid()::text), ('m4', gen_random_uuid()::text), ('m5', gen_random_uuid()::text),
    ('l1', gen_random_uuid()::text), ('l2', gen_random_uuid()::text), ('lo', gen_random_uuid()::text), ('orphan_med', gen_random_uuid()::text);
  for i in 1..npool loop insert into rbac_t.pool values (i, pool_ids[i], pool_em[i]); end loop;

  -- B. The 21 login seats (borrowed logins, relabelled inside the transaction), plus anon and service_role (database roles, no login).
  --    "home" = the home row the seat gets (user_facility_access, by email, as the screen reads it).
  insert into rbac_t.seat (ord, label, dbrole, prim, adds, home, note) values
    (1,  'exec',             'authenticated', 'executive_director',            null, null, 'edit'),
    (2,  'appmgr',           'authenticated', 'app_manager',                   null, null, 'edit'),
    (3,  'homedir',          'authenticated', 'home_director',                 null, null, 'edit'),
    (4,  'teamlead',         'authenticated', 'compliance_manager',            null, null, 'edit (Team Lead)'),
    (5,  'rsc',              'authenticated', 'resident_services_coordinator', null, null, 'edit'),
    (6,  'office',           'authenticated', 'office_manager',                null, null, 'edit'),
    (7,  'overseerA',        'authenticated', 'home_overseer',                 null, 'f1', 'overseer, her home only (real home ' || hn1 || ')'),
    (8,  'overseerB',        'authenticated', 'home_overseer',                 null, 'f2', 'overseer, her home only (real home ' || hn2 || ')'),
    (9,  'homeadminA',       'authenticated', 'home_admin',                    null, 'f1', 'add/update medications + insert logs, home ' || hn1),
    (10, 'homeadminB',       'authenticated', 'home_admin',                    null, 'f2', 'same, home ' || hn2),
    (11, 'caregiverA',       'authenticated', 'caregiver',                     null, 'f1', 'insert logs only, home ' || hn1),
    (12, 'caregiverB',       'authenticated', 'caregiver',                     null, 'f2', 'insert logs only, home ' || hn2),
    (13, 'caregiver_nohome', 'authenticated', 'caregiver',                     null, null, 'caregiver with no home row'),
    (14, 'placement',        'authenticated', 'placement_agent',               null, null, 'no access'),
    (15, 'acctmgr',          'authenticated', 'accounting_manager',            null, null, 'no access'),
    (16, 'it',               'authenticated', 'it_department',                 null, null, 'no access'),
    (17, 'nofunc',           'authenticated', null,                            null, null, 'no functional role: no access'),
    (19, 'borrow_view',      'authenticated', 'placement_agent',               '["caregiver"]'::jsonb, 'f1', 'caregiver only as an ADDITIONAL role: reads, cannot log'),
    (20, 'borrow_edit',      'authenticated', 'accounting_manager',            '["placement_agent","resident_services_coordinator"]'::jsonb, null, 'edit via additional RSC (mirrors the live login)'),
    (21, 'mixed',            'authenticated', 'home_admin',                    '["compliance_manager"]'::jsonb, null, 'home_admin primary + edit additional: highest wins'),
    (23, 'legacy',           'authenticated', 'care_home_staff',               null, 'f1', 'legacy token WITH a home row: no access'),
    (24, 'anon',             'anon',          null,                            null, null, 'signed out'),
    (25, 'service_role',     'service_role',  null,                            null, null, 'edge functions');
  select count(*) into nlogin from rbac_t.seat where dbrole = 'authenticated';
  npass := ceil(nlogin::numeric / npool)::int;
  -- login seat number i (0-based) goes to pass i / npool + 1 and borrows pool login (i mod npool) + 1. anon and service_role ride along in pass 1.
  update rbac_t.seat s set pass = ((q.rn - 1) / npool) + 1, uid = pool_ids[((q.rn - 1) % npool) + 1], email = pool_em[((q.rn - 1) % npool) + 1]
    from (select ord, row_number() over (order by ord) rn from rbac_t.seat where dbrole = 'authenticated') q where s.ord = q.ord;
  update rbac_t.seat set pass = 1 where dbrole <> 'authenticated';
  insert into pf_echo (k, v) values ('pool size / login seats / passes', npool || ' / ' || nlogin || ' / ' || npass),
    ('homes used (home numbers, not names)', hn1 || ' and ' || hn2), ('unplaced resident r3', r3_kind);

  -- C. The test rows. Five medications (m4 DISCONTINUED, m5 with a NULL status) and three log rows (one an ORPHAN, like the real orphan) on REAL resident ids.
  --    The MAR audit triggers fire on these inserts (as on any insert); the audit rows are rolled back with everything else.
  insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, status) values
    (rbac_t.m('m1')::uuid, r1, 'rbac-test-r1',         '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m2')::uuid, r2, 'rbac-test-r2',         '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m3')::uuid, r3, 'rbac-test-r3',         '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m4')::uuid, r1, 'rbac-test-r1-stopped', '5mg', 'daily', 'oral', 'discontinued'),
    (rbac_t.m('m5')::uuid, r1, 'rbac-test-r1-nullst',  '5mg', 'daily', 'oral', null);
  insert into public.medication_log (id, medication_id, resident_id, status) values
    (rbac_t.m('l1')::uuid, rbac_t.m('m1')::uuid, r1, 'given'),
    (rbac_t.m('l2')::uuid, rbac_t.m('m2')::uuid, r2, 'given'),
    (rbac_t.m('lo')::uuid, rbac_t.m('orphan_med')::uuid, r1, 'given');

  insert into pf_echo (k, v) values
    ('REAL functional_assignment rows of the borrowed logins, before any change (removed inside the transaction, restored by the rollback)', (select count(*) from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool))::text),
    ('REAL user_facility_access rows of the borrowed logins, before any change', (select count(*) from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool))::text),
    ('user_profile rows written', '0 (never touched)');

  -- D. State S0 = production as it is right now (overseer portal applied, this migration not): relabel each pass's logins, run every seat.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S0_live_now', p);
    perform rbac_t.check_deadline('after S0 pass ' || p);
  end loop;
  perform rbac_t.check_deadline('before the DDL');

  -- E. The DDL: my migration, re-hashed right before it runs.
  for rec in select * from rbac_texts where kind = 'ddl' order by ord loop
    if md5(rec.body) <> rec.want_md5 or encode(sha256(convert_to(rec.body, 'UTF8')), 'hex') <> rec.want_sha256 then
      raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH at execution time for % (nothing from it was executed)', rec.k; end if;
    execute rec.body;
    insert into pf_echo (k, v) values ('executed ' || rec.k, 'hash re-checked, ok');
  end loop;

  -- F. State S2 = after my migration.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S2_with_pr_c', p);
    perform rbac_t.check_deadline('after S2 pass ' || p);
  end loop;

  -- G. MAR audit re-check (needs four seats at the same time: executive, overseer A, caregiver A, home admin A).
  update rbac_t.seat set uid = pool_ids[1], email = pool_em[1] where label = 'exec';
  update rbac_t.seat set uid = pool_ids[2], email = pool_em[2] where label = 'overseerA';
  update rbac_t.seat set uid = pool_ids[3], email = pool_em[3] where label = 'caregiverA';
  update rbac_t.seat set uid = pool_ids[4], email = pool_em[4] where label = 'homeadminA';
  v := rbac_t.relabel(array['exec', 'overseerA', 'caregiverA', 'homeadminA']);

  perform rbac_t.check_deadline('before the report');
  -- H. The report. Stored here, raised by the bootstrap. Order: the answers first (expectations, changes, S2, audit, messages, catalogue), the context last.
  insert into pf_echo (k, v) values ('elapsed seconds since the batch started', round(extract(epoch from clock_timestamp() - (select t0 from pg_temp.batch_clock)), 1)::text);
  -- the end markers also appear inside this very code, so they are searched from the END of the delivered text (reverse + strpos)
  q := current_query(); rq := reverse(q); ln := length(q);
  qs := strpos(q, '-- LIVE DRY RUN, part 0 of 4');
  qe := ln - strpos(rq, reverse('end $boot$;')) - length('end $boot$;') + 2 + length('end $boot$;') - 1;
  p15 := ln - strpos(rq, reverse('-- LIVE DRY RUN, part 1.5 of 4')) - length('-- LIVE DRY RUN, part 1.5 of 4') + 2;
  insert into pf_echo (k, v) values
    ('delivered WHOLE', format('%s chars, md5 %s', ln, md5(q))),
    ('delivered CORE (first marker .. end of bootstrap)', case when qs > 0 and qe > qs then format('%s chars, md5 %s', qe - qs + 1, md5(substr(q, qs, qe - qs + 1))) else 'markers not found' end),
    ('delivered chars BEFORE the core / first 100', format('%s / %s', greatest(qs - 1, 0), replace(left(q, least(greatest(qs - 1, 0), 100)), E'\n', '~'))),
    ('delivered chars AFTER the core / first 100', format('%s / %s', greatest(ln - qe, 0), replace(left(substr(q, qe + 1), 100), E'\n', '~'))),
    ('delivered PART 0 md5 (= 00_guard.sql)', case when qs > 0 then md5(substr(q, qs, strpos(q, 'create temp table rbac_texts') - qs)) else 'n/a' end),
    ('delivered BOOTSTRAP md5 (= 05_bootstrap.sql minus last newline)', case when p15 > 0 and qe > p15 then md5(substr(q, p15, qe - p15 + 1)) else 'n/a' end);
  rep := E'MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)\n';
  rep := rep || E'\n== 0. EXPECTATIONS (written from the rules, not copied from this run) vs the S2 matrix\n' || array_to_string(array(select * from rbac_t.check_expected('S2_with_pr_c')), E'\n');
  rep := rep || E'\n\n== 1. CHANGES S0 -> S2 (CHG = at least one case in that table/command differs)\n' || array_to_string(array(select * from rbac_t.totals('S0_live_now', 'S2_with_pr_c')), E'\n')
              || E'\n' || array_to_string(array(select * from rbac_t.grid('S0_live_now', 'S2_with_pr_c')), E'\n');
  rep := rep || E'\n\n== 2. MATRIX S2_with_pr_c (after my migration)\n' || array_to_string(array(select * from rbac_t.matrix('S2_with_pr_c')), E'\n')
              || E'\ncases: ' || rbac_t.legend() || E'\ncells: rN = N rows seen, ok = insert allowed, nK = K rows touched, X = refused 42501, B = refused 23001 (medication has logs)';
  rep := rep || E'\n\n== 3. MAR AUDIT RE-CHECK (S2)\n' || array_to_string(array(select * from rbac_t.audit_check()), E'\n');
  rep := rep || E'\n\n== 4. THE DELETE ERROR TEXT AS A SIGNED-IN LOGIN GETS IT (S2)\n';
  rep := rep || 'caregiver A deleting a medication: ' || rbac_t.as_seat('caregiverA', format('delete from public.medication where id = %L', rbac_t.m('m1'))) || E'\n';
  rep := rep || 'executive deleting a medication that has a log: ' || rbac_t.as_seat('exec', format('delete from public.medication where id = %L', rbac_t.m('m1'))) || E'\n';
  rep := rep || 'executive deleting a medication with no logs: ' || rbac_t.as_seat('exec', format('delete from public.medication where id = %L', rbac_t.m('m3'))) || E'\n';
  rep := rep || E'\n== 5. CATALOGUE IN S2\n';
  rep := rep || 'policies: ' || (select string_agg(t || ': ' || ps, ' ; ' order by t) from (
            select c.relname t, string_agg(regexp_replace(p.polname, '^medication(_log)?_', '') || case when p.polpermissive then '' else '(RESTRICTIVE)' end, ', ' order by p.polname) ps
            from pg_policy p join pg_class c on c.oid = p.polrelid where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) group by c.relname) x) || E'\n';
  rep := rep || 'triggers: ' || (select string_agg(c.relname || '.' || regexp_replace(t.tgname, '^trg_(medication_log_|medication_)?', '') || case when t.tgtype & 1 = 1 then '(row)' else '(statement)' end, ', ' order by c.relname, t.tgname)
                                   from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and t.tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)) || E'\n';
  rep := rep || format(E'authenticated privileges: medication=%s medication_log=%s ; anon select? %s\n',
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) pr where has_table_privilege('authenticated', 'public.medication', pr)),
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) pr where has_table_privilege('authenticated', 'public.medication_log', pr)),
      has_table_privilege('anon', 'public.medication', 'SELECT') or has_table_privilege('anon', 'public.medication_log', 'SELECT'));
  rep := rep || 'EXECUTE (anon/authenticated/service_role/public; t=yes f=no): ' || (select string_agg(regexp_replace(f, '^public\.(medication_?)?', '') || ' ' || case when has_function_privilege('anon', f, 'EXECUTE') then 't' else 'f' end || '/'
                                  || case when has_function_privilege('authenticated', f, 'EXECUTE') then 't' else 'f' end || '/' || case when has_function_privilege('service_role', f, 'EXECUTE') then 't' else 'f' end || '/'
                                  || case when has_function_privilege('public', f, 'EXECUTE') then 't' else 'f' end, ' ; ' order by f)
              from unnest(array['public.medication_access_level()', 'public.medication_can_log(uuid)', 'public.medication_can_manage(uuid)', 'public.medication__primary_role()',
                                'public.medication__resident_home_ok(uuid)', 'public.medication__resident_left(uuid)']) f) || E'\n';
  rep := rep || E'\n== 6. MATRIX S0_live_now (production as it is now, before this migration; same cases and legend as section 2)\n' || array_to_string(array(select * from rbac_t.matrix('S0_live_now')), E'\n');
  rep := rep || E'\n\n== 7. PRE-FLIGHT, HASHES AND THE DELIVERED TEXT\n';
  for rec in select * from pf_echo order by ord loop rep := rep || rec.k || ': ' || rec.v || E'\n'; end loop;
  rep := rep || E'\n== 8. WHAT THE SETUP WROTE, SUMMED OVER ALL RELABELS (all rolled back): ' || (select string_agg(regexp_replace(what, ' \(.*\)', '') || ' ' || s, '; ' order by mo) from (select what, sum(n) s, min(ord) mo from rbac_t.log group by what) q) || E'\n';
  rep := rep || E'\nEND OF REPORT. If you can read this line, the planned error ran and the whole batch was rolled back.';
  insert into rbac_report values (rep);
end $run$;
$rbac_t$, 'a9020ea13ef477e8ce49570c8e8eb8ae', '90fba716b79794b46202f4156ca5769d1446c0c26d4ba55b22d1cf5d63612e73');
-- LIVE DRY RUN, part 1.5 of 4: the BOOTSTRAP. It is the only code in this batch that is not hash-checked by something else, so it is kept small.
-- It (1) proves part 0 really took effect (a typo there must STOP the batch, not weaken it), (2) verifies EVERY embedded text: the one migration text AND
-- the three harness files (pre-flight, scaffold, run), md5 and sha256, and (3) only then runs the harness from the verified, stored text.
-- Everything runs inside THIS one DO block, so the 50 s statement_timeout from part 0 covers the whole run.
do $boot$
declare rec record; bad text := ''; n int; n2 int; v_md5 text; v_sha text;
begin
  if current_setting('lock_timeout') <> '3s' then raise exception 'MEDICATION-RBAC STOP: lock_timeout is %, expected 3s', current_setting('lock_timeout'); end if;
  if current_setting('statement_timeout') <> '50s' then raise exception 'MEDICATION-RBAC STOP: statement_timeout is %, expected 50s', current_setting('statement_timeout'); end if;
  if current_setting('server_version_num')::int >= 170000 then execute 'set local transaction_timeout = ''50s'''; end if;   -- PostgreSQL 17+ only; an extra cap, not relied on
  if not exists (select 1 from pg_trigger t where t.tgname = 'no_commit' and t.tgrelid = 'pg_temp.commit_guard'::regclass and t.tgdeferrable and t.tginitdeferred and t.tgenabled = 'O')
     or (select count(*) from commit_guard) <> 1 then
    raise exception 'MEDICATION-RBAC STOP: the commit guard is not in force'; end if;
  select count(*) filter (where kind = 'ddl'), count(*) filter (where kind = 'harness') into n, n2 from rbac_texts;
  if n <> 1 or n2 <> 3 then raise exception 'MEDICATION-RBAC STOP: expected 1 migration text and 3 harness texts, found % and % (nothing executed)', n, n2; end if;
  for rec in select * from rbac_texts order by ord loop
    v_md5 := md5(rec.body); v_sha := encode(sha256(convert_to(rec.body, 'UTF8')), 'hex');
    if v_md5 <> rec.want_md5 or v_sha <> rec.want_sha256 then
      bad := bad || format(E'\n  %s: md5 got %s want %s | sha256 got %s want %s', rec.k, v_md5, rec.want_md5, v_sha, rec.want_sha256);
    end if;
  end loop;
  if bad <> '' then raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH (a harness or migration text differs from the one hashed), nothing executed:%', bad; end if;
  for rec in select * from rbac_texts where kind = 'harness' order by ord loop
    execute rec.body;
  end loop;
  if not exists (select 1 from rbac_report) then raise exception 'MEDICATION-RBAC STOP: the harness finished without a report'; end if;
  raise exception '%', (select txt from rbac_report limit 1) using errcode = 'P0777';
end $boot$;