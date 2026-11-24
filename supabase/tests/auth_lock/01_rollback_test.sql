-- Dry run for 20261123232500_auth_lock_request.sql. NEVER PERSISTS.
--
-- Run as ONE batch: the migration file first, then this file
-- (cat migration test > batch.sql). The DO block below ends
-- in RAISE EXCEPTION, so the whole batch - the migration included - rolls back.
-- The exception message carries the full result log as JSON.
--
-- It temporarily changes live rows INSIDE that transaction (is_active of a few
-- accounts, one banned_until, one user's sessions) to exercise the guards; all of
-- it is undone by the rollback. Run the read-only "after" selects to confirm.

do $dry$
declare
  v_log   jsonb := '[]'::jsonb;
  v_owner constant uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  v_pass  integer := 0;
  v_fail  integer := 0;
  v_err   text;
  v_hint  text;
  v_user  uuid;
  v_ed    uuid[];
  v_n     integer;
  v_s0 integer; v_s1 integer; v_t0 integer; v_t1 integer; v_all_s0 integer; v_all_s1 integer;
  v_ban_before jsonb; v_ban_after jsonb;

begin
  -- helper-free logging: each check appends {t, ok, detail}
  -- ── 0. snapshot of the existing bans (must be identical at the end) ───────
  select coalesce(jsonb_object_agg(id::text, banned_until), '{}'::jsonb) into v_ban_before
    from auth.users where banned_until is not null;
  v_log := v_log || jsonb_build_object('t','existing banned_until BEFORE','ok',true,'detail',v_ban_before);

  -- ── 1. table security ────────────────────────────────────────────────────
  v_n := (select count(*) from pg_policy where polrelid = 'public.auth_lock_request'::regclass);
  v_log := v_log || jsonb_build_object('t','auth_lock_request: RLS on, zero policies',
    'ok', (select relrowsecurity from pg_class where oid='public.auth_lock_request'::regclass) and v_n = 0,
    'detail', jsonb_build_object('rls', (select relrowsecurity from pg_class where oid='public.auth_lock_request'::regclass), 'policies', v_n));
  v_log := v_log || jsonb_build_object('t','auth_lock_request: anon/authenticated have NO privilege, service_role has select/insert/update',
    'ok', not has_table_privilege('anon','public.auth_lock_request','select,insert,update,delete')
      and not has_table_privilege('authenticated','public.auth_lock_request','select,insert,update,delete')
      and has_table_privilege('service_role','public.auth_lock_request','select')
      and has_table_privilege('service_role','public.auth_lock_request','insert')
      and has_table_privilege('service_role','public.auth_lock_request','update'),
    'detail', jsonb_build_object(
      'anon_any', has_table_privilege('anon','public.auth_lock_request','select,insert,update,delete'),
      'authenticated_any', has_table_privilege('authenticated','public.auth_lock_request','select,insert,update,delete'),
      'service_role_select', has_table_privilege('service_role','public.auth_lock_request','select')));
  v_log := v_log || jsonb_build_object('t','functions: anon/authenticated cannot execute any of the 4; service_role can run the 3 helpers',
    'ok', not has_function_privilege('anon','public.auth_lock_revoke_sessions(uuid)','execute')
      and not has_function_privilege('authenticated','public.auth_lock_revoke_sessions(uuid)','execute')
      and not has_function_privilege('anon','public.auth_lock_is_admin(uuid)','execute')
      and not has_function_privilege('authenticated','public.auth_lock_is_admin(uuid)','execute')
      and not has_function_privilege('anon','public.auth_lock_active_admin_count(uuid)','execute')
      and not has_function_privilege('authenticated','public.auth_lock_active_admin_count(uuid)','execute')
      and not has_function_privilege('anon','public.user_profile_is_active_lock()','execute')
      and not has_function_privilege('authenticated','public.user_profile_is_active_lock()','execute')
      and has_function_privilege('service_role','public.auth_lock_revoke_sessions(uuid)','execute')
      and has_function_privilege('service_role','public.auth_lock_is_admin(uuid)','execute')
      and has_function_privilege('service_role','public.auth_lock_active_admin_count(uuid)','execute'),
    'detail', null);

  -- ── 2. administrator definition on live data ─────────────────────────────
  v_log := v_log || jsonb_build_object('t','active administrators (live)',
    'ok', true,
    'detail', (select jsonb_agg(jsonb_build_object('id', up.id, 'role', up.role,
                 'app_manager', exists(select 1 from public.functional_assignment fa where lower(fa.user_email)=lower(up.email) and fa.assigned_role='app_manager'),
                 'is_admin_fn', public.auth_lock_is_admin(up.id),
                 'others_excluding_self', public.auth_lock_active_admin_count(up.id)))
               from public.user_profile up where up.is_active and public.auth_lock_is_admin(up.id)));

  -- ── 3. owner can never be deactivated ────────────────────────────────────
  v_err := null; v_hint := null;
  begin
    update public.user_profile set is_active = false where id = v_owner;
  exception when others then
    get stacked diagnostics v_err = message_text, v_hint = pg_exception_hint;
  end;
  v_log := v_log || jsonb_build_object('t','owner: deactivation refused',
    'ok', v_hint = 'owner_account'
      and (select is_active from public.user_profile where id = v_owner)
      and not exists (select 1 from public.auth_lock_request where user_id = v_owner),
    'detail', jsonb_build_object('error', v_err, 'hint', v_hint,
      'still_active', (select is_active from public.user_profile where id = v_owner),
      'requests_for_owner', (select count(*) from public.auth_lock_request where user_id = v_owner)));

  -- ── 4. a normal user: deactivate -> lock request; reactivate -> supersede ──
  select up.id into v_user from public.user_profile up
   where up.is_active and up.id <> v_owner and not public.auth_lock_is_admin(up.id)
   order by up.created_at limit 1;
  update public.user_profile set is_active = false where id = v_user;
  v_log := v_log || jsonb_build_object('t','non-admin deactivated -> exactly one pending LOCK request',
    'ok', (select count(*) from public.auth_lock_request where user_id = v_user and action='lock' and status='pending') = 1
      and (select count(*) from public.auth_lock_request where user_id = v_user) = 1,
    'detail', (select jsonb_agg(to_jsonb(r) - 'last_error') from public.auth_lock_request r where user_id = v_user));
  update public.user_profile set is_active = true where id = v_user;
  v_log := v_log || jsonb_build_object('t','reactivated -> lock request superseded, one pending UNLOCK request',
    'ok', (select count(*) from public.auth_lock_request where user_id = v_user and action='lock' and status='superseded') = 1
      and (select count(*) from public.auth_lock_request where user_id = v_user and action='unlock' and status='pending') = 1,
    'detail', (select jsonb_agg(jsonb_build_object('action',action,'status',status) order by created_at, action) from public.auth_lock_request where user_id = v_user));
  -- an UPDATE that does not change is_active queues nothing
  update public.user_profile set is_active = true where id = v_user;
  v_log := v_log || jsonb_build_object('t','no-op is_active update queues nothing',
    'ok', (select count(*) from public.auth_lock_request where user_id = v_user) = 2,
    'detail', (select count(*) from public.auth_lock_request where user_id = v_user));

  -- ── 5. last active administrator ─────────────────────────────────────────
  select array_agg(up.id order by up.created_at) into v_ed
    from public.user_profile up
   where up.is_active and up.id <> v_owner and public.auth_lock_is_admin(up.id);

  -- 5a. owner counts while NOT banned: the third executive can still be deactivated
  v_err := null; v_hint := null;
  begin
    update public.user_profile set is_active = false where id = v_ed[1];
    update public.user_profile set is_active = false where id = v_ed[2];
    update public.user_profile set is_active = false where id = v_ed[3];
  exception when others then
    get stacked diagnostics v_err = message_text, v_hint = pg_exception_hint;
  end;
  v_log := v_log || jsonb_build_object('t','owner (unbanned) keeps the system recoverable: 3 other admins can be deactivated',
    'ok', v_err is null and (select count(*) from public.user_profile where is_active and public.auth_lock_is_admin(id)) = 1,
    'detail', jsonb_build_object('error', v_err, 'active_admins_left', (select count(*) from public.user_profile where is_active and public.auth_lock_is_admin(id))));
  update public.user_profile set is_active = true where id = any (v_ed);   -- restore for 5b

  -- 5b. owner BANNED (in this transaction only): a banned admin does not count
  update auth.users set banned_until = now() + interval '1 year' where id = v_owner;
  v_err := null; v_hint := null;
  begin
    update public.user_profile set is_active = false where id = v_ed[1];
    update public.user_profile set is_active = false where id = v_ed[2];
    update public.user_profile set is_active = false where id = v_ed[3];
  exception when others then
    get stacked diagnostics v_err = message_text, v_hint = pg_exception_hint;
  end;
  v_log := v_log || jsonb_build_object('t','owner banned -> the LAST non-banned administrator is refused',
    'ok', v_hint = 'last_active_administrator',
    'detail', jsonb_build_object('error', v_err, 'hint', v_hint,
      'executives_still_active', (select count(*) from public.user_profile where id = any (v_ed) and is_active)));
  -- the block's sub-transaction undoes updates 1 and 2 together with the refused 3rd
  update auth.users set banned_until = null where id = v_owner;

  -- ── 6. session / refresh-token revocation touches only the target ─────────
  select u into v_user from (
    select up.id u from public.user_profile up
     where up.id <> v_owner and exists (select 1 from auth.sessions s where s.user_id = up.id)
     order by (select count(*) from auth.sessions s where s.user_id = up.id) desc limit 1) q;
  if v_user is null then
    v_log := v_log || jsonb_build_object('t','revoke helper','ok',false,'detail','no non-owner account with a session found to test on');
  else
    select count(*) into v_s0 from auth.sessions where user_id = v_user;
    select count(*) into v_t0 from auth.refresh_tokens where user_id = v_user::text and not revoked;
    select count(*) into v_all_s0 from auth.sessions;
    perform public.auth_lock_revoke_sessions(v_user);
    select count(*) into v_s1 from auth.sessions where user_id = v_user;
    select count(*) into v_t1 from auth.refresh_tokens where user_id = v_user::text and not revoked;
    select count(*) into v_all_s1 from auth.sessions;
    v_log := v_log || jsonb_build_object('t','revoke helper: target sessions 0, unrevoked refresh tokens 0, everyone else untouched',
      'ok', v_s1 = 0 and v_t1 = 0 and v_s0 > 0 and (v_all_s0 - v_all_s1) = v_s0,
      'detail', jsonb_build_object('target_sessions_before', v_s0, 'target_sessions_after', v_s1,
        'target_unrevoked_tokens_before', v_t0, 'target_unrevoked_tokens_after', v_t1,
        'all_sessions_before', v_all_s0, 'all_sessions_after', v_all_s1));
  end if;

  -- ── 7. existing bans unchanged ───────────────────────────────────────────
  select coalesce(jsonb_object_agg(id::text, banned_until), '{}'::jsonb) into v_ban_after
    from auth.users where banned_until is not null;
  v_log := v_log || jsonb_build_object('t','existing banned_until values unchanged (inside the transaction)',
    'ok', v_ban_before = v_ban_after, 'detail', jsonb_build_object('before', v_ban_before, 'after', v_ban_after));

  -- ── 8. every request row this run created (all rolled back) ───────────────
  v_log := v_log || jsonb_build_object('t','all auth_lock_request rows in this transaction',
    'ok', true,
    'detail', jsonb_build_object('count', (select count(*) from public.auth_lock_request),
      'by_action_status', (select jsonb_object_agg(action||':'||status, n) from (select action, status, count(*) n from public.auth_lock_request group by 1,2) z)));

  select count(*) filter (where (e->>'ok')::boolean), count(*) filter (where not (e->>'ok')::boolean)
    into v_pass, v_fail from jsonb_array_elements(v_log) e;

  raise exception 'AUTH_LOCK_DRY_RUN pass=% fail=% log=%', v_pass, v_fail, jsonb_pretty(v_log);
end
$dry$;
