-- Close the temp-table shadowing hole in functions that decide access (owner request 2026-12-13, found by the independent reviewer of PR #1288).
-- Undo, one step (outside this folder so a merge never applies it): supabase/rollbacks/20261212194720_rollback_definer_search_path_pg_temp.sql
-- Doc: docs/security/SEC_H_DEFINER_SEARCH_PATH.md.   Proof: bash scripts/verify-definer-search-path-sql.sh  (and the rolled-back live batch in supabase/tests/definer_search_path/).
--
-- THE HOLE. PostgreSQL searches the session's temporary schema (pg_temp) FIRST for a table name unless pg_temp is written into search_path
-- explicitly, and `authenticated` / `anon` hold TEMP on the database (through PUBLIC). A function whose body names a table without a schema
-- (user_profile, functional_assignment, ...) therefore reads whatever temp table a signed-in login created with that name, and a
-- SECURITY DEFINER function does so with its owner's rights. Reproduced by the reviewer on PR #1288: a home_director created temp tables named
-- user_profile and functional_assignment, can_run_payout() went from false to true, and the facility_lease_payment policies then returned all 33
-- rows. The chain was can_run_payout() (search_path = public, so pg_temp implicit and first) -> _has_functional_role() (NO search_path at all,
-- unqualified user_profile / functional_assignment). Everything built on can_run_payout() was exposed, including the live #1351 lease gate.
--
-- THE FIX. Put pg_temp LAST in the function's own search_path. Then the real public table is found first and a temp table of the same name is
-- only reached when no public object has that name. Nothing else changes: bodies, signatures, owners, grants, volatility and return values are
-- untouched (ALTER FUNCTION ... SET search_path edits proconfig only; the proof compares md5(prosrc) before and after).
--
-- WHAT IS CHANGED (read from live 2026-12-13, all owned by postgres, none belongs to an extension):
--   1. EVERY SECURITY DEFINER function in schema public whose search_path does not already end with pg_temp. 516 on the day it was read:
--        17 with no search_path at all, 478 with `public`, 13 with `public, extensions`, 4 with `pg_catalog, public`, 4 with the empty string.
--      They are found BY RULE when this runs, so a definer function added by another merge between the reading and this migration is covered too.
--      New path = the old path with pg_temp appended (any pg_temp already in it is moved to the end):
--        none                 -> public, pg_temp          (see the exception below)
--        public               -> public, pg_temp
--        public, extensions   -> public, extensions, pg_temp
--        pg_catalog, public   -> pg_catalog, public, pg_temp
--        "" (empty)           -> pg_catalog, pg_temp     (an empty path still searches pg_catalog first, so this is the same set, with pg_temp last)
--      Exception: a function with NO search_path used to run on the caller's default path (public, extensions). If its body calls a function of
--      the `extensions` schema (pgcrypto, uuid-ossp, pg_net) without a schema name, it gets `public, extensions, pg_temp` so it keeps working.
--      None of the 17 does (checked); the rule only guards a future one.
--   2. SIXTEEN SECURITY INVOKER functions that decide who may do what and are reachable by a signed-in login: the six role helpers used inside
--      RLS policies (_can_access_ssn, _can_impersonate, _can_manage_external_link, _can_read_audit_log, _current_functional_role,
--      _is_bank_statement_leadership), the four impersonation / user-list functions that read user_profile (get_impersonation_context,
--      list_all_users, list_impersonation_candidates, start_impersonation), note_assignable_users, three more functions used in policies
--      (overseer_can_change_object, overseer_visible_doc_types, task_attachment_can_read), and dup_override_note_text and get_payout_runs which read
--      user_profile. An INVOKER function runs as the CALLER, so the caller shadowing user_profile there changes the answer the caller gets: the same
--      role spoof, with no definer function involved. Same new path rule as above (none -> public, pg_temp; public -> public, pg_temp).
--      The other ~209 INVOKER functions are NOT touched (see the doc): they do not read the role tables and are not used by policies.
--
-- NOT CHANGED, ON PURPOSE: TEMP on the database is NOT revoked. anon and authenticated only hold it through PUBLIC, so revoking it means revoking
-- it from PUBLIC, which also takes it from authenticator, service_role, supabase_auth_admin, supabase_storage_admin, pgbouncer and the other platform
-- roles. Nothing found needs it (the doc lists what was checked), but this cannot be proved from here for the platform's own services, so it is
-- left for a separate decision. With pg_temp last in every function path the shadowing no longer works whether or not TEMP is revoked.
--
-- Safety: all-or-nothing. If any one function cannot be altered, or any function is still unprotected at the end, the whole migration fails
-- and nothing is changed. Idempotent: a function that already ends with pg_temp is skipped, so a second run changes nothing.
-- No table, policy, grant, trigger, cron job or setting is created, changed or dropped. No billing object is touched.
-- Ledger: 20261212194720 is above the live ledger max (20261212194700, read 2026-12-13) and BELOW the open bucket stack (20261212194800-195100), so it must merge before
-- those; re-check right before merge (CLAUDE.md 0A rule 3).

do $sp$
declare
  r           record;
  v_tokens    text[];
  v_new       text;
  v_changed   int := 0;
  v_ext_kept  int := 0;
  v_failed    text[] := '{}';
  v_left      int;
  v_missing   text;
  -- the SECURITY INVOKER functions named in part 2 of the header (schema public; signature without the schema)
  v_invoker   text[] := array[
    '_can_access_ssn()', '_can_impersonate()', '_can_manage_external_link()', '_can_read_audit_log()',
    '_current_functional_role()', '_is_bank_statement_leadership()', 'dup_override_note_text(jsonb,text,uuid,timestamp with time zone)',
    'get_impersonation_context(uuid)', 'get_payout_runs(date,date)', 'list_all_users()', 'list_impersonation_candidates()',
    'note_assignable_users()', 'overseer_can_change_object(text)', 'overseer_visible_doc_types()', 'start_impersonation(uuid)',
    'task_attachment_can_read(text)'
  ];
begin
  -- A named function that is gone (renamed or dropped by another change) is reported, not fatal.
  for v_missing in select s from unnest(v_invoker) s where to_regprocedure('public.' || s) is null loop
    raise notice 'search_path: named invoker function % does not exist any more; skipped', v_missing;
  end loop;

  for r in
    select p.oid, p.oid::regprocedure as sig, p.prosrc, p.prokind,
           (select substr(x, length('search_path=') + 1)
              from unnest(coalesce(p.proconfig, '{}'::text[])) x
             where x like 'search_path=%' limit 1) as cur
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')   -- never an extension's own function
       and (p.prosecdef
            or p.oid = any (array(select to_regprocedure('public.' || s)::oid from unnest(v_invoker) s
                                   where to_regprocedure('public.' || s) is not null)))
     order by p.oid::regprocedure::text
  loop
    if r.cur is not null and r.cur ~ 'pg_temp"?\s*$' then
      continue;                                              -- already safe
    end if;

    -- old path tokens, without any pg_temp and without the empty-string marker
    v_tokens := array(select btrim(t)
                        from unnest(string_to_array(coalesce(r.cur, ''), ',')) t
                       where btrim(t) not in ('', '""', 'pg_temp'));

    if r.cur is null then
      -- no path before: it ran on the caller's default path, so use public alone (the 17 read live use nothing from `extensions`) unless the
      -- body calls an `extensions` function without a schema name.
      v_tokens := array['public'];
      if exists (select 1 from pg_proc q join pg_namespace qn on qn.oid = q.pronamespace
                  where qn.nspname = 'extensions'
                    and r.prosrc ~* ('(^|[^a-z0-9_.])' || q.proname || '\s*\(')) then
        v_tokens := array['public', 'extensions'];
        v_ext_kept := v_ext_kept + 1;
      end if;
    elsif cardinality(v_tokens) = 0 then
      v_tokens := array['pg_catalog'];                       -- was the empty string
    end if;

    v_new := array_to_string(v_tokens, ', ') || ', pg_temp';
    begin
      execute format('alter %s %s set search_path = %s', case when r.prokind = 'p' then 'procedure' else 'function' end, r.sig, v_new);
      v_changed := v_changed + 1;
    exception when others then
      v_failed := v_failed || (r.sig::text || ' [' || sqlstate || ': ' || sqlerrm || ']');
    end;
  end loop;

  if cardinality(v_failed) > 0 then
    raise exception 'search_path: % function(s) could not be altered, nothing was changed: %', cardinality(v_failed), array_to_string(v_failed, '; ');
  end if;

  -- Self-check: nothing in scope is left without pg_temp last.
  select count(*) into v_left
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind in ('f', 'p')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     and (p.prosecdef
          or p.oid = any (array(select to_regprocedure('public.' || s)::oid from unnest(v_invoker) s
                                 where to_regprocedure('public.' || s) is not null)))
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) x
                      where x like 'search_path=%' and x ~ 'pg_temp"?\s*$');
  if v_left <> 0 then
    raise exception 'search_path self-check failed: % function(s) still lack pg_temp last', v_left;
  end if;

  raise notice 'search_path: % function(s) changed (% kept `extensions` in the path)', v_changed, v_ext_kept;
end
$sp$;
