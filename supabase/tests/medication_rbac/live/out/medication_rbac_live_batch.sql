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
insert into rbac_texts values ('ovr_core_helpers', 1, 'ddl', $rbac_t$create or replace function public.overseer__role() returns text
language sql stable security definer set search_path = public as $$
  select public.normalize_role(fa.assigned_role)
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by fa.created_at limit 1
$$;
create or replace function public.overseer__is_overseer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.overseer__role() = 'home_overseer', false)
$$;
create or replace function public.overseer__my_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where u.user_id = auth.uid()
     or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~'))
$$;
create or replace function public.overseer__home_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_facility is not null and p_facility in (select public.overseer__my_homes())
$$;
revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid) from public;
$rbac_t$, '04b6dca041dceb173a6bbc83c88ef84b', 'e6122763268ba1f4bcb899f6271f1f8d6d3307a8e147652c060604c8ab1f500b');
insert into rbac_texts values ('ovr_m2_access_fn', 2, 'ddl', $rbac_t$-- ── 1. one home-scoped question, asked by every new policy ───────────────────
create or replace function public.overseer_can_access_resident(p_resident text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__my_homes()))
$$;
revoke all on function public.overseer_can_access_resident(text) from public;
revoke all on function public.overseer_can_access_resident(text) from anon;
grant execute on function public.overseer_can_access_resident(text) to authenticated, service_role;

$rbac_t$, '5eea7fe0965cae1246a8080d33cfcc07', '4140e209ecca218ca930106b4f31fb0faee60cda56bb68c83d94321152709ba8');
insert into rbac_texts values ('ovr_m2_audit', 3, 'ddl', $rbac_t$-- ── 3. MAR audit: who changed what, and when (for every role) ────────────────
create table if not exists public.medication_audit (
  id uuid primary key default gen_random_uuid(),
  acted_at timestamptz not null default now(),
  table_name text not null check (table_name in ('medication', 'medication_log')),
  action text not null check (action in ('insert', 'update', 'delete')),
  row_id uuid,
  resident_id uuid,
  actor_id uuid,          -- effective_actor_uuid(auth.uid()): the attribution seat
  real_actor_id uuid,     -- the real login (auth.uid())
  old_row jsonb,
  new_row jsonb
);
create index if not exists medication_audit_resident_idx on public.medication_audit (resident_id, acted_at desc);
alter table public.medication_audit enable row level security;
revoke all on public.medication_audit from anon;
revoke all on public.medication_audit from public;
revoke all on public.medication_audit from authenticated;
grant select on public.medication_audit to authenticated;
drop policy if exists medication_audit_select on public.medication_audit;
create policy medication_audit_select on public.medication_audit for select to authenticated
  using ((select public.can_open_resident_records()));

-- Every audit write that FAILS is counted here (when, which row, what error), so a silent gap in the history can be seen.
-- Read it with: select count(*), max(failed_at) from public.medication_audit_failure;
create table if not exists public.medication_audit_failure (
  id uuid primary key default gen_random_uuid(),
  failed_at timestamptz not null default clock_timestamp(),
  table_name text,
  action text,
  row_id uuid,
  resident_id uuid,
  actor_id uuid,
  error_state text,
  error_message text
);
alter table public.medication_audit_failure enable row level security;
revoke all on public.medication_audit_failure from anon;
revoke all on public.medication_audit_failure from public;
revoke all on public.medication_audit_failure from authenticated;
grant select on public.medication_audit_failure to authenticated;
drop policy if exists medication_audit_failure_select on public.medication_audit_failure;
create policy medication_audit_failure_select on public.medication_audit_failure for select to authenticated
  using ((select public.is_exec()));

create or replace function public.medication_audit_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- An audit failure must never block a medication save: it is logged as a warning and the save goes through.
  begin
    insert into public.medication_audit (table_name, action, row_id, resident_id, actor_id, real_actor_id, old_row, new_row)
    values (tg_table_name, lower(tg_op),
            coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'id', null)::uuid,
            coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'resident_id', null)::uuid,
            public.effective_actor_uuid(auth.uid()), auth.uid(),
            case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
            case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end);
  exception when others then
    raise warning 'medication_audit write failed (%): %', sqlstate, sqlerrm;
    begin
      insert into public.medication_audit_failure (table_name, action, row_id, resident_id, actor_id, error_state, error_message)
      values (tg_table_name, lower(tg_op),
              coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'id', null)::uuid,
              coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'resident_id', null)::uuid,
              public.effective_actor_uuid(auth.uid()), sqlstate, sqlerrm);
    exception when others then
      raise warning 'medication_audit_failure write also failed (%): %', sqlstate, sqlerrm;
    end;
  end;
  return coalesce(new, old);
end $$;
revoke all on function public.medication_audit_write() from public;
revoke all on function public.medication_audit_write() from anon;
revoke all on function public.medication_audit_write() from authenticated;

create or replace function public.medication_audit_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'The MAR audit cannot be changed or deleted.' using errcode = '42501';
end $$;
revoke all on function public.medication_audit_append_only() from public;
revoke all on function public.medication_audit_append_only() from anon;

drop trigger if exists trg_medication_audit_write on public.medication;
create trigger trg_medication_audit_write after insert or update or delete on public.medication
  for each row execute function public.medication_audit_write();
drop trigger if exists trg_medication_log_audit_write on public.medication_log;
create trigger trg_medication_log_audit_write after insert or update or delete on public.medication_log
  for each row execute function public.medication_audit_write();
drop trigger if exists trg_medication_audit_append_only on public.medication_audit;
create trigger trg_medication_audit_append_only before update or delete on public.medication_audit
  for each row execute function public.medication_audit_append_only();

$rbac_t$, 'e377c58ec599d25967d097bc4c037be1', '2a40fa1ef358065cb136c075a4c9ed95623017adc3ff134139fa63e8d7abef59');
insert into rbac_texts values ('ovr_m3_wrappers', 4, 'ddl', $rbac_t$-- Granted wrappers: a policy expression runs with the CALLER's privileges, so it can only call functions the caller may execute.
create or replace function public.overseer_lock_applies() returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__is_overseer() $$;

create or replace function public.overseer_home_facility_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__home_ok(p_facility) $$;

create or replace function public.overseer_home_room_ok(p_room uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.room rm where rm.id = p_room and public.overseer__home_ok(rm.facility_id))
$$;

do $grants$
declare f text;
begin
  foreach f in array array['overseer_lock_applies()', 'overseer_home_facility_ok(uuid)', 'overseer_home_room_ok(uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $grants$;

-- The same revokes written out function by function (the loop above does the same work; these literal lines are what the
-- definer-grant guard reads).
revoke all on function public.overseer_lock_applies() from public, anon;
grant execute on function public.overseer_lock_applies() to authenticated, service_role;
revoke all on function public.overseer_home_facility_ok(uuid) from public, anon;
grant execute on function public.overseer_home_facility_ok(uuid) to authenticated, service_role;
revoke all on function public.overseer_home_room_ok(uuid) from public, anon;
grant execute on function public.overseer_home_room_ok(uuid) to authenticated, service_role;


$rbac_t$, '72aa159b19f53532a25c1c2705317350', '244976e5f0cbb6046599427408ec31bcddf04e12a9afb9a4a84b0cda21dde070');
insert into rbac_texts values ('ovr_m3_lock_medication_only', 5, 'ddl', $rbac_t$-- Tables keyed by resident_id (uuid): the row is visible only if the caller is not an overseer, or the resident is in her homes.
do $lock$
declare t text;
begin
  foreach t in array array['medication', 'medication_log'] loop
    execute format('drop policy if exists %I on public.%I', t || '_overseer_home_lock', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated '
      'using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text)) '
      'with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text))',
      t || '_overseer_home_lock', t);
  end loop;
end $lock$;
$rbac_t$, '6d755aac9513e30039fa7d24d591132c', '86ce656d67e12ff415217f703704a7dcaf0df57bb6c302c3f4ee863cea73490f');
insert into rbac_texts values ('mine', 6, 'ddl', $rbac_t$-- Medication RBAC (PR C): lock public.medication and public.medication_log. DRAFT, pending owner approval; not live until merged.
--
-- BEFORE: each table had ONE policy, authenticated_all (FOR ALL, USING true, WITH CHECK true), plus DELETE/INSERT/SELECT/UPDATE
-- granted to authenticated. Any signed-in login could read, change and delete every resident's medications and administration log.
--
-- WHO CAN READ / WRITE WHAT (CLAUDE.md section 0B). "Held" roles = a login's primary functional role plus its additional_roles, counting
-- ONLY the tokens listed here (exact match, no legacy tokens, no normalisation). The login must be active (user_profile.is_active).
--   VIEW AND EDIT (read, insert, update, never delete):
--     executive_director, app_manager, home_director, compliance_manager (Team Lead), resident_services_coordinator, office_manager,
--     and a platform admin (user_profile.role = 'admin') who has NO functional role.
--     Administrator Overseer (home_overseer, PRIMARY role only): read, insert, update, but ONLY for a resident with an active assignment
--     in one of her own homes (public.overseer_can_access_resident, migration 2 of the overseer portal). Same rule as migrations 2 and 3.
--   VIEW ONLY (read; no insert, no update, no delete): home_admin, caregiver.
--   NO ACCESS: everyone else (placement_agent, accounting_manager unless it also holds a listed role, it_department, any login with no
--     functional role, an inactive login, anon). A login holding several roles gets the HIGHEST level among the listed ones.
--   NOBODY DELETES: there is no DELETE policy and DELETE is revoked from authenticated. A medication is stopped by status
--     ('discontinued'). service_role (edge functions such as analyze-med-list) bypasses row security and is not affected.
--   medication_log ties to medication: an insert or update must name a medication that belongs to the SAME resident as the log row.
--   The 1 existing orphan log row is not touched; because its medication does not exist, an UPDATE of it is refused by that tie.
--
-- DEPENDS ON the overseer portal migrations (20261201140500 .. 20261201203000): public.overseer_can_access_resident(text), the
-- restrictive policy overseer_home_lock on both tables (ANDed with the policies below), and the MAR audit triggers. It must be applied AFTER
-- them, and refuses to run otherwise (precondition below). It does not edit any of those files.
-- The MAR audit triggers (trg_medication_audit_write, trg_medication_log_audit_write) are not touched; deletes can no longer reach them
-- from a signed-in login.
--
-- ROLLBACK: supabase/rollbacks/20261204000000_rollback_medication_rbac_policies.sql
-- PROOF: scripts/verify-medication-rbac-sql.sh (throwaway cluster) and supabase/tests/medication_rbac/ (rolled-back live batch).

do $pre$
begin
  if to_regprocedure('public.overseer_can_access_resident(text)') is null then
    raise exception 'medication RBAC needs the overseer portal migrations first (public.overseer_can_access_resident(text) is missing)';
  end if;
  if to_regclass('public.medication') is null or to_regclass('public.medication_log') is null then
    raise exception 'public.medication / public.medication_log not found';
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

-- ── 2. replace the open policy with one policy per command (no DELETE policy) ──
drop policy if exists authenticated_all on public.medication;
drop policy if exists authenticated_all on public.medication_log;

drop policy if exists medication_select on public.medication;
create policy medication_select on public.medication for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_insert on public.medication;
create policy medication_insert on public.medication for insert to authenticated
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_update on public.medication;
create policy medication_update on public.medication for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
  with check ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_log_select on public.medication_log;
create policy medication_log_select on public.medication_log for select to authenticated
  using ((select public.medication_access_level()) is not null or public.overseer_can_access_resident(resident_id::text));

drop policy if exists medication_log_insert on public.medication_log;
create policy medication_log_insert on public.medication_log for insert to authenticated
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id));

drop policy if exists medication_log_update on public.medication_log;
create policy medication_log_update on public.medication_log for update to authenticated
  using ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
  with check (
    ((select public.medication_access_level()) = 'edit' or public.overseer_can_access_resident(resident_id::text))
    and exists (select 1 from public.medication m
                where m.id = medication_log.medication_id and m.resident_id = medication_log.resident_id));

-- ── 3. nobody deletes: the privilege goes too, so the refusal does not depend on a policy being absent ──
revoke delete on public.medication from authenticated;
revoke delete on public.medication_log from authenticated;

notify pgrst, 'reload schema';
$rbac_t$, '87337ef36b6b79b399a7808bfe1392fd', '8754a2e3f676c0b26ec006baf3d550526b2e3a47f1d99acb8bde77e401d8f35d');
insert into rbac_texts values ('preflight', 7, 'harness', $rbac_t$-- LIVE DRY RUN, part 1 of 4: pre-flight. READ-ONLY. Every failure here is a planned STOP that happens before any write.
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
$rbac_t$, '6b032a8bbb51c338460655565240bebd', '4c2d20da381a8a390f9cb3cb788353f1bf83e6a9332bec5afe98763c3c94de22');
insert into rbac_texts values ('scaffold', 8, 'harness', $rbac_t$-- LIVE DRY RUN, part 2 of 4: scaffolding. Creates ONLY new objects in a new schema (rbac_t); rolled back with everything else.
-- Same battery as supabase/tests/medication_rbac/20_battery.sql (22 cases per seat), but every id comes from rbac_t.meta, so it acts on REAL residents.
create schema rbac_t;
grant usage on schema rbac_t to public;
create table rbac_t.meta (k text primary key, v text);
create table rbac_t.pool (ord int primary key, uid uuid not null, email text not null);
create table rbac_t.seat (ord int primary key, label text unique not null, dbrole text not null, prim text, adds jsonb, pass int, uid uuid, email text, note text);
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

create function rbac_t.m(p_k text) returns text language sql stable as $$ select v from rbac_t.meta where k = p_k $$;

-- Runs ONE statement as the CURRENT role, reports what happened, and always undoes it.
create function rbac_t.try(p_sql text, p_kind text) returns text language plpgsql as $$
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
declare r1 text := rbac_t.m('r1'); r2 text := rbac_t.m('r2'); r3 text := rbac_t.m('r3');
        m1 text := rbac_t.m('m1'); m2 text := rbac_t.m('m2'); m3 text := rbac_t.m('m3');
        l1 text := rbac_t.m('l1'); l2 text := rbac_t.m('l2'); lo text := rbac_t.m('lo'); om text := rbac_t.m('orphan_med');
begin
  return query select * from (values
    (1,  'M.sel',        'count', format('select count(*) from public.medication where id in (%L, %L, %L)', m1, m2, m3)),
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
    (22, 'L.sel_all',    'count', 'select count(*) from public.medication_log')
  ) t(case_ord, case_name, kind, sql);
end $$;

-- Gives the pass's seats their test roles by relabelling the borrowed logins (the main chat's harness does the same). Runs as the OWNER role.
-- Writes: delete + insert on functional_assignment for the borrowed logins; delete (+ insert for overseers) on user_facility_access. Nothing on user_profile.
create function rbac_t.relabel(p_labels text[]) returns text language plpgsql as $$
declare d1 bigint; d2 bigint; i1 bigint; i2 bigint; f1 uuid := rbac_t.m('f1')::uuid; f2 uuid := rbac_t.m('f2')::uuid;
begin
  if current_user in ('authenticated', 'anon') then raise exception 'MEDICATION-RBAC STOP: relabel must run as the owner role, not %', current_user; end if;
  delete from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool);
  get diagnostics d1 = row_count;
  -- a borrowed login's REAL home access must not leak into an overseer seat
  delete from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool);
  get diagnostics d2 = row_count;
  insert into public.functional_assignment (user_email, assigned_role, additional_roles)
    select email, prim, adds from rbac_t.seat where label = any (p_labels) and dbrole = 'authenticated' and prim is not null;
  get diagnostics i1 = row_count;
  insert into public.user_facility_access (user_id, user_email, facility_id)
    select uid, email, case label when 'overseerA' then f1 else f2 end from rbac_t.seat where label = any (p_labels) and label in ('overseerA', 'overseerB');
  get diagnostics i2 = row_count;
  insert into rbac_t.log (what, n) values ('functional_assignment rows deleted (real rows of the borrowed logins)', d1), ('user_facility_access rows deleted', d2),
     ('functional_assignment rows inserted (test roles)', i1), ('user_facility_access rows inserted (overseers)', i2);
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

create function rbac_t.matrix(p_state text) returns setof text language sql stable as $$
  with abbr as (
    select ord, label, case_ord,
           case when outcome like 'refused(42501)' then 'X' when outcome like 'refused(%' then 'X' || substr(outcome, 9, 5)
                when outcome like 'rows=%' then 'r' || substr(outcome, 6) when outcome like 'n=%' then 'n' || substr(outcome, 3) else outcome end as a
    from rbac_t.res where state = p_state),
  rws as (select ord, label, string_agg(format('%-3s', a), '' order by case_ord) r from abbr group by ord, label)
  select line from (
    select 0 as k, format('%s <= seats', string_agg(format('%-3s', case_ord), '' order by case_ord)) as line from (select distinct case_ord from abbr) h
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

-- The MAR audit re-check, in S2. Real writes by an executive and by overseer A on test rows, a refused delete, an owner-side delete.
create function rbac_t.audit_check() returns setof text language plpgsql as $$
declare r1 uuid := rbac_t.m('r1')::uuid; u_exec uuid := (select uid from rbac_t.seat where label = 'exec'); u_a uuid := (select uid from rbac_t.seat where label = 'overseerA');
        x uuid; y uuid; z uuid; w uuid; n0 bigint; n1 bigint; rec record; v text;
begin
  select count(*) into n0 from public.medication_audit;
  return next format('AUDIT: rows in medication_audit before these writes = %s', n0);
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
  select count(*) into n0 from public.medication_audit;
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := rbac_t.try(format('delete from public.medication where id = %L', x), 'dml');
  reset role;
  select count(*) into n1 from public.medication_audit;
  return next format('AUDIT: executive delete attempt -> %s ; audit rows before=%s after=%s (%s)', v, n0, n1, case when n0 = n1 then 'no row written' else 'ROW WRITTEN' end);
  perform set_config('request.jwt.claims', '', true);
  delete from public.medication_log where id in (y, w);
  delete from public.medication where id in (x, z);
  for rec in
    select table_name, action, count(*) n, count(*) filter (where real_actor_id = u_exec) by_exec, count(*) filter (where real_actor_id = u_a) by_a, count(*) filter (where real_actor_id is null) by_none
    from public.medication_audit group by 1, 2 order by 1, 2
  loop
    return next format('AUDIT: %-15s %-7s rows=%s  by_exec=%s  by_overseerA=%s  no_login=%s', rec.table_name, rec.action, rec.n, rec.by_exec, rec.by_a, rec.by_none);
  end loop;
  return next format('AUDIT: total rows now = %s ; audit write failures recorded = %s', (select count(*) from public.medication_audit), (select count(*) from public.medication_audit_failure));
  return next format('AUDIT: update of audit rows by the owner -> %s', rbac_t.try('update public.medication_audit set old_row = null', 'dml'));
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := rbac_t.try('delete from public.medication_audit', 'dml');
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return next format('AUDIT: delete of audit rows by a signed-in login -> %s', v);
  return next format('AUDIT: audit triggers present on the two tables = %s', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where not t.tgisinternal and c.relname in ('medication', 'medication_log') and t.tgname like 'trg_%audit_write'));
end $$;
$rbac_t$, '0faf4c2a1aefba345be49b02c9df08b2', 'e519c09d38fb1bd3bd68c9274b7f2180de5a6ee834a65d49e11cd4eee6193d2d');
insert into rbac_texts values ('run', 9, 'harness', $rbac_t$-- LIVE DRY RUN, part 3 of 4: the run. Always ends in ONE planned error (SQLSTATE P0777) whose text starts
--   "MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)".
-- This text does NOT raise the error itself: it stores the report in rbac_report and the bootstrap raises it (a short error context).
-- Any other ending means something stopped it; every ending rolls the whole batch back (see the commit guard in part 0).
do $run$
declare
  pool_ids uuid[]; pool_em text[]; npool int; nlogin int; npass int; i int; p int; nrun int; rec record;
  f1 uuid; f2 uuid; hn1 text; hn2 text; r1 uuid; r2 uuid; r3 uuid; r3_kind text;
  rep text := ''; v text; q text; rq text; qs int; qe int; p15 int; ln int;
begin
  -- A. Read-only: who to borrow, which two homes, which residents. (The 7 logins with no functional role are NOT in the pool.)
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
  select r.id into r1 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f1 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false order by r.id limit 1;
  select r.id into r2 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f2 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false order by r.id limit 1;
  -- r3: a REAL resident with no active assignment (any status), else a random id (medication.resident_id has no foreign key)
  select r.id into r3 from public.resident r where not exists (select 1 from public.assignment a where a.resident_id = r.id and a.status = 'active') order by r.id limit 1;
  r3_kind := case when r3 is null then 'random id (no real unplaced resident found)' else 'real resident with no active assignment' end;
  if r3 is null then r3 := gen_random_uuid(); end if;
  if r1 is null or r2 is null then raise exception 'MEDICATION-RBAC STOP: no active resident found in the two homes'; end if;

  insert into rbac_t.meta values ('f1', f1::text), ('f2', f2::text), ('r1', r1::text), ('r2', r2::text), ('r3', r3::text),
    ('m1', gen_random_uuid()::text), ('m2', gen_random_uuid()::text), ('m3', gen_random_uuid()::text),
    ('l1', gen_random_uuid()::text), ('l2', gen_random_uuid()::text), ('lo', gen_random_uuid()::text), ('orphan_med', gen_random_uuid()::text);
  for i in 1..npool loop insert into rbac_t.pool values (i, pool_ids[i], pool_em[i]); end loop;

  -- B. The 20 seats: 18 borrowed-login seats (relabelled inside the transaction), plus anon and service_role (database roles, no login).
  insert into rbac_t.seat (ord, label, dbrole, prim, adds, note) values
    (1,  'exec',         'authenticated', 'executive_director',            null,                                                   'edit'),
    (2,  'appmgr',       'authenticated', 'app_manager',                   null,                                                   'edit'),
    (3,  'homedir',      'authenticated', 'home_director',                 null,                                                   'edit'),
    (4,  'teamlead',     'authenticated', 'compliance_manager',            null,                                                   'edit (Team Lead)'),
    (5,  'rsc',          'authenticated', 'resident_services_coordinator', null,                                                   'edit'),
    (6,  'office',       'authenticated', 'office_manager',                null,                                                   'edit'),
    (7,  'overseerA',    'authenticated', 'home_overseer',                 null,                                                   'edit, her home only (real home ' || hn1 || ')'),
    (8,  'overseerB',    'authenticated', 'home_overseer',                 null,                                                   'edit, her home only (real home ' || hn2 || ')'),
    (9,  'homeadmin',    'authenticated', 'home_admin',                    null,                                                   'view only'),
    (10, 'caregiver',    'authenticated', 'caregiver',                     null,                                                   'view only'),
    (11, 'placement',    'authenticated', 'placement_agent',               null,                                                   'no access'),
    (12, 'acctmgr',      'authenticated', 'accounting_manager',            null,                                                   'no access'),
    (13, 'it',           'authenticated', 'it_department',                 null,                                                   'no access'),
    (14, 'nofunc',       'authenticated', null,                            null,                                                   'no functional role: no access'),
    (15, 'borrow_view',  'authenticated', 'placement_agent',               '["caregiver"]'::jsonb,                                 'borrowed view-only seat'),
    (16, 'borrow_edit',  'authenticated', 'accounting_manager',            '["placement_agent","resident_services_coordinator"]'::jsonb, 'edit via additional RSC (mirrors the live login)'),
    (17, 'mixed',        'authenticated', 'home_admin',                    '["compliance_manager"]'::jsonb,                        'view primary + edit additional: highest wins'),
    (18, 'legacy',       'authenticated', 'care_home_staff',               null,                                                   'legacy token: no access'),
    (19, 'anon',         'anon',          null,                            null,                                                   'signed out'),
    (20, 'service_role', 'service_role',  null,                            null,                                                   'edge functions');
  select count(*) into nlogin from rbac_t.seat where dbrole = 'authenticated';
  npass := ceil(nlogin::numeric / npool)::int;
  -- login seat number i (0-based) goes to pass i / npool + 1 and borrows pool login (i mod npool) + 1. anon and service_role ride along in pass 1.
  update rbac_t.seat s set pass = ((q.rn - 1) / npool) + 1, uid = pool_ids[((q.rn - 1) % npool) + 1], email = pool_em[((q.rn - 1) % npool) + 1]
    from (select ord, row_number() over (order by ord) rn from rbac_t.seat where dbrole = 'authenticated') q where s.ord = q.ord;
  update rbac_t.seat set pass = 1 where dbrole <> 'authenticated';
  insert into pf_echo (k, v) values ('pool size / login seats / passes', npool || ' / ' || nlogin || ' / ' || npass),
    ('homes used (home numbers, not names)', hn1 || ' and ' || hn2), ('unplaced resident r3', r3_kind);

  -- C. The test rows. Three medications and three log rows (one an ORPHAN, like the real one) on REAL resident ids. No trigger exists on these tables yet.
  insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, status) values
    (rbac_t.m('m1')::uuid, r1, 'rbac-test-r1', '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m2')::uuid, r2, 'rbac-test-r2', '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m3')::uuid, r3, 'rbac-test-r3', '5mg', 'daily', 'oral', 'active');
  insert into public.medication_log (id, medication_id, resident_id, status) values
    (rbac_t.m('l1')::uuid, rbac_t.m('m1')::uuid, r1, 'given'),
    (rbac_t.m('l2')::uuid, rbac_t.m('m2')::uuid, r2, 'given'),
    (rbac_t.m('lo')::uuid, rbac_t.m('orphan_med')::uuid, r1, 'given');

  insert into pf_echo (k, v) values
    ('REAL functional_assignment rows of the borrowed logins, before any change (removed inside the transaction, restored by the rollback)', (select count(*) from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool))::text),
    ('REAL user_facility_access rows of the borrowed logins, before any change', (select count(*) from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool))::text),
    ('user_profile rows written', '0 (never touched)');

  -- D. State S0 = production as it is right now: relabel each pass's logins, run every seat.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S0_live_today', p);
    perform rbac_t.check_deadline('after S0 pass ' || p);
  end loop;
  perform rbac_t.check_deadline('before the DDL');

  -- E. The DDL: five overseer fragments cut from the real files, then my migration, each re-hashed right before it runs.
  for rec in select * from rbac_texts where kind = 'ddl' order by ord loop
    if md5(rec.body) <> rec.want_md5 or encode(sha256(convert_to(rec.body, 'UTF8')), 'hex') <> rec.want_sha256 then
      raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH at execution time for % (nothing from it was executed)', rec.k; end if;
    execute rec.body;
    insert into pf_echo (k, v) values ('executed ' || rec.k, 'hash re-checked, ok');
  end loop;

  -- F. State S2 = after the overseer fragments and my migration.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S2_with_pr_c', p);
    perform rbac_t.check_deadline('after S2 pass ' || p);
  end loop;

  -- G. MAR audit re-check (needs the exec and overseer A seats at the same time).
  update rbac_t.seat set uid = pool_ids[1], email = pool_em[1] where label = 'exec';
  update rbac_t.seat set uid = pool_ids[2], email = pool_em[2] where label = 'overseerA';
  v := rbac_t.relabel(array['exec', 'overseerA']);

  perform rbac_t.check_deadline('before the report');
  -- H. The report. Stored here, raised by the bootstrap. Order: the answers first (changes, S2, audit, catalogue), the context last.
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
  rep := rep || E'\n== 1. CHANGES S0 -> S2 (CHG = at least one case in that table/command differs)\n' || array_to_string(array(select * from rbac_t.totals('S0_live_today', 'S2_with_pr_c')), E'\n')
              || E'\n' || array_to_string(array(select * from rbac_t.grid('S0_live_today', 'S2_with_pr_c')), E'\n');
  rep := rep || E'\n\n== 2. MATRIX S2_with_pr_c (after the overseer fragments and my migration)\n' || array_to_string(array(select * from rbac_t.matrix('S2_with_pr_c')), E'\n')
              || E'\ncases: ' || rbac_t.legend() || E'\ncells: rN = N rows seen, ok = insert allowed, nK = K rows touched, X = refused 42501';
  rep := rep || E'\n\n== 3. MAR AUDIT RE-CHECK (S2)\n' || array_to_string(array(select * from rbac_t.audit_check()), E'\n');
  rep := rep || E'\n\n== 4. CATALOGUE IN S2\n';
  for rec in select c.relname || ' | ' || p.polname || ' | ' || case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end
                  || ' | ' || case when p.polpermissive then 'permissive' else 'RESTRICTIVE' end as l
           from pg_policy p join pg_class c on c.oid = p.polrelid where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) order by 1 loop
    rep := rep || rec.l || E'\n';
  end loop;
  rep := rep || format(E'authenticated privileges: medication=%s medication_log=%s ; delete allowed? medication=%s medication_log=%s ; anon select? %s\n',
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) pr where has_table_privilege('authenticated', 'public.medication', pr)),
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) pr where has_table_privilege('authenticated', 'public.medication_log', pr)),
      has_table_privilege('authenticated', 'public.medication', 'DELETE'), has_table_privilege('authenticated', 'public.medication_log', 'DELETE'),
      has_table_privilege('anon', 'public.medication', 'SELECT') or has_table_privilege('anon', 'public.medication_log', 'SELECT'));
  rep := rep || format(E'medication_access_level() executable by: anon=%s authenticated=%s service_role=%s public=%s\n',
      has_function_privilege('anon', 'public.medication_access_level()', 'EXECUTE'), has_function_privilege('authenticated', 'public.medication_access_level()', 'EXECUTE'),
      has_function_privilege('service_role', 'public.medication_access_level()', 'EXECUTE'), has_function_privilege('public', 'public.medication_access_level()', 'EXECUTE'));
  rep := rep || E'\n== 5. MATRIX S0_live_today (production as it is now; same cases and legend as section 2)\n' || array_to_string(array(select * from rbac_t.matrix('S0_live_today')), E'\n');
  rep := rep || E'\n\n== 6. PRE-FLIGHT, HASHES AND THE DELIVERED TEXT\n';
  for rec in select * from pf_echo order by ord loop rep := rep || rec.k || ': ' || rec.v || E'\n'; end loop;
  rep := rep || E'\n== 7. WHAT THE SETUP WROTE, SUMMED OVER ALL 7 RELABELS (3 passes x 2 states + the audit seats; all rolled back)\n';
  for rec in select what, sum(n) s, min(ord) mo from rbac_t.log group by what order by min(ord) loop rep := rep || rec.what || ': ' || rec.s || E'\n'; end loop;
  rep := rep || E'\nEND OF REPORT. If you can read this line, the planned error ran and the whole batch was rolled back.';
  insert into rbac_report values (rep);
end $run$;
$rbac_t$, '2d466679581f7bca4e92e59309a1fd9c', '08c4efaf8650107cbe80b837b88a1fa671c0c12d177aa0804b8c195b0cc6f7f0');
-- LIVE DRY RUN, part 1.5 of 4: the BOOTSTRAP. It is the only code in this batch that is not hash-checked by something else, so it is kept small.
-- It (1) proves part 0 really took effect (a typo there must STOP the batch, not weaken it), (2) verifies EVERY embedded text: the six migration texts AND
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
  if n <> 6 or n2 <> 3 then raise exception 'MEDICATION-RBAC STOP: expected 6 migration texts and 3 harness texts, found % and % (nothing executed)', n, n2; end if;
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