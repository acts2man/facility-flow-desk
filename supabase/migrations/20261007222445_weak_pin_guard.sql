-- PIN guard rails: refuse easy-to-guess 6-digit PINs when a PIN is set or
-- changed. Applies to set_sensitive_doc_pin and therefore to set_ssn_pin,
-- which passes straight through to it (20261007021931_unified_six_digit_pin.sql).
--
-- Refused (1,102 of the 1,000,000 possible PINs):
--   * all one digit ............ 000000, 777777            (10)
--   * straight run up .......... 012345 .. 456789, 567890   (6, incl. wrap)
--   * straight run down ........ 987654 .. 543210, 098765   (6, incl. wrap)
--   * repeating pair ........... 121212, 909090             (90)
--   * repeating triple ......... 123123, 907907, 112112     (990)
-- Only those two wrap-around runs are refused; 678901 / 210987 are allowed.
-- The example list both the screen and the SQL proofs use is
-- supabase/tests/one_pin/weak_pin_examples.json.
--
-- The check runs right after the "6 digits" check and BEFORE the current-PIN
-- check, so a too-simple new PIN never uses up one of the 5 tries.
--
-- Nothing else changes: unlocking, the shared lockout, the reset and every
-- other function are untouched. PINs already set are not re-checked here
-- (none were set when this was written; see the PR).
-- Rollback: the previous set_sensitive_doc_pin is the one in
-- 20261007021931_unified_six_digit_pin.sql (live md5 8a40b2e09edd062f937a411950a01f5c).

create or replace function public._sensitive_doc_pin_is_weak(p_pin text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_pin ~ '^(\d)\1{5}$'                  -- all one digit
      or p_pin ~ '^(\d\d)\1\1$'                 -- repeating pair
      or p_pin ~ '^(\d{3})\1$'                  -- repeating triple
      or position(p_pin in '01234567890') > 0   -- straight run up (+ 567890)
      or position(p_pin in '09876543210') > 0;  -- straight run down (+ 098765)
$$;

revoke all on function public._sensitive_doc_pin_is_weak(text) from public, anon, authenticated;

create or replace function public.set_sensitive_doc_pin(
  p_current_pin text default null, p_new_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_check jsonb;
begin
  if not _can_access_sensitive_docs() then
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
$$;

notify pgrst, 'reload schema';
