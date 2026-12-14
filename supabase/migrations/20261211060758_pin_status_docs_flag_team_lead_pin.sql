-- Team Leads (compliance_manager) can SET their one 6-digit PIN and pass the PIN
-- pre-flight on SSN screens, WITHOUT gaining any PIN-locked document.
-- Owner decision 2026-12-11 ("option 2"); follows 20261210234200, which added
-- compliance_manager to _can_access_ssn().
--
-- THE PROBLEM THIS SOLVES. Every SSN screen first asks get_ssn_pin_status() ->
-- sensitive_doc_pin_status() whether the caller `can_access`, and refuses on the
-- spot when it is false. That flag was _can_access_sensitive_docs() (the document
-- allow-list, which does NOT include compliance_manager). set_sensitive_doc_pin()
-- (behind set_ssn_pin) gated on the same function. So a Team Lead who now passes
-- _can_access_ssn() still could not get past the pre-flight or create the PIN that
-- reveal_ssn / edit_ssn require.
--
-- WHAT CHANGES (two functions, one stated change each; every other line of each
-- body is live's, read 2026-12-11, md5 80d0d335babbd071e2c72bec021c199e and
-- 404b30cdae2b5c2ae679d036ab98b560 - the live proof reverses the change and checks
-- the md5 matches, so "live plus exactly this" is verified, not asserted):
--
--   sensitive_doc_pin_status()
--     'can_access'      was  _can_access_sensitive_docs()
--                       now  _can_access_sensitive_docs() OR _can_access_ssn()
--                       = "may use the PIN for SSNs / credentials". Every SSN and
--                       facility-credential screen reads this one.
--     'can_access_docs' NEW  _can_access_sensitive_docs() only
--                       = "may open PIN-locked DOCUMENTS". SensitiveDocLink,
--                       PinLockedDocActions and the sensitive-doc-access edge
--                       function read this one. A Team Lead gets false.
--
--   set_sensitive_doc_pin()   (set_ssn_pin delegates to it)
--     gate  was  not _can_access_sensitive_docs()
--           now  not (_can_access_sensitive_docs() or _can_access_ssn())
--     The 6-digit rule, the weak-PIN block, the current-PIN check on a change,
--     the bcrypt hash and the sensitive_doc_access_log 'pin_set' row are untouched.
--     The 5-wrong-tries / 15-minute lock lives in _check_sensitive_doc_pin(), which
--     is not touched.
--
-- DELIBERATELY NOT CHANGED (so a Team Lead still cannot open a locked document by
-- any route): _can_access_sensitive_docs(); verify_sensitive_doc_pin() (the
-- document unlock every view / upload / delete in the edge function calls);
-- staff_sensitive_docs_list(); _guard_pin_locked_resident_document(); the policies
-- on sensitive_doc_access_log / staff_sensitive_doc_access_log; and the storage
-- rules - resident-sensitive-documents and staff-sensitive-documents have no
-- policy for any signed-in role, so only the edge function (service role, after
-- verify_sensitive_doc_pin) can read them.
--
-- ORDER OF DEPLOY (the one thing that is not automatic). The edge function
-- supabase/functions/sensitive-doc-access is NOT declared in config.toml, so a
-- merge does not deploy it. Its canUnlock() now reads can_access_docs and falls
-- back to can_access when that key is absent, so it is correct both before and
-- after this migration. Deploy the edge function BEFORE (or with) the merge. If it
-- is deployed after, then from the moment this migration applies until it is, the
-- live copy still reads can_access, which now includes Team Leads, and a Team Lead
-- could add the FIRST W-9 / ACH file on a staff tab (the one upload that asks for
-- no PIN). She still could not view, replace or delete any file: those call
-- verify_sensitive_doc_pin().
--
-- SECURITY DEFINER functions: the revokes below are no-ops on live (both already
-- carry only postgres / authenticated / service_role) and exist so
-- scripts/lint-definer-grants.mjs can see the same file closes PUBLIC and anon.
-- CREATE OR REPLACE keeps the owner, the existing grants and the search_path.

create or replace function public.sensitive_doc_pin_status()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare r sensitive_doc_pin%rowtype;
begin
  select * into r from sensitive_doc_pin where user_id = auth.uid();
  return jsonb_build_object(
    'can_access',      (_can_access_sensitive_docs() or _can_access_ssn()),
    'can_access_docs', _can_access_sensitive_docs(),
    'has_pin',      r.user_id is not null,
    'locked',       (r.locked_until is not null and r.locked_until > now()),
    'locked_until', r.locked_until);
end;
$function$;

create or replace function public.set_sensitive_doc_pin(p_current_pin text default null::text, p_new_pin text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_check jsonb;
begin
  if not (_can_access_sensitive_docs() or _can_access_ssn()) then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_new_pin is null or p_new_pin !~ '^\d{6}$' then
    return jsonb_build_object('error', 'PIN must be exactly 6 digits');
  end if;
  if _sensitive_doc_pin_is_weak(p_new_pin) then
    return jsonb_build_object('error', 'PIN_TOO_SIMPLE');
  end if;

  if exists (select 1 from sensitive_doc_pin where user_id = v_uid) then
    v_check := _check_sensitive_doc_pin(p_current_pin, 'pin_change', null, null);
    if v_check ? 'error' then
      return v_check - 'attempt_failed';
    end if;
  end if;

  insert into sensitive_doc_pin (user_id, pin_hash, failed_attempts, locked_until, updated_at)
  values (v_uid, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)), 0, null, now())
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();

  select email into v_email from user_profile where id = v_uid;
  insert into sensitive_doc_access_log (user_id, user_email, action, success)
  values (v_uid, v_email, 'pin_set', true);
  return jsonb_build_object('success', true);
end;
$function$;

revoke all on function public.sensitive_doc_pin_status() from public, anon;
revoke all on function public.set_sensitive_doc_pin(text, text) from public, anon;

notify pgrst, 'reload schema';
