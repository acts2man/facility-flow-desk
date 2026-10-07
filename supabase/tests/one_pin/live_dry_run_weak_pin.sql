-- LIVE DRY RUN of the weak-PIN guard (20261007222445_weak_pin_guard.sql). NEVER COMMITS.
--
-- Self-contained: the migration is inlined BYTE-FOR-BYTE between the
-- >>> BEGIN / <<< END markers (src/lib/__tests__/pinPolicy.test.js fails if it
-- drifts from supabase/migrations/).
--
-- HOW TO RUN: as ONE Supabase MCP execute_sql call, the whole file as one
-- string (one implicit transaction). The LAST statement deliberately raises
-- DRY_RUN_ROLLED_BACK with every result row, so everything rolls back: the new
-- helper function, the replaced set_sensitive_doc_pin, the test PIN, every log
-- row. Nothing can commit. Do NOT run it with psql -f or statement by
-- statement; the ONE-TRANSACTION GUARD below kills its own connection if the
-- statements are not sharing one transaction.
--
-- Acts as ONE real user picked by ROLE: N = an active non-admin
-- accounting_manager in the accounting department. If N already has a PIN,
-- that row is removed INSIDE this transaction (rolled back with everything
-- else) so the run starts clean; the result only says whether one existed.

-- ── ONE-TRANSACTION GUARD ──────────────────────────────────────────────────
select set_config('dry.one_tx', 'yes', true);
do $$ begin
  if coalesce(current_setting('dry.one_tx', true), '') <> 'yes' then
    perform pg_terminate_backend(pg_backend_pid());   -- not one transaction: stop here
  end if;
end $$;

set local lock_timeout = '5s';
set local statement_timeout = '120s';
create temp table _dry (n serial primary key, step text not null, result jsonb);
grant select, insert on _dry to authenticated;
grant usage on sequence _dry_n_seq to authenticated;
create function pg_temp.rec(p_step text, p_result jsonb) returns void language sql
  as $f$ insert into pg_temp._dry (step, result) values (p_step, p_result) $f$;
grant execute on function pg_temp.rec(text, jsonb) to authenticated;

select pg_temp.rec('00 before', jsonb_build_object(
  'live_max_version',        (select max(version) from supabase_migrations.schema_migrations),
  'pins_set',                (select count(*) from sensitive_doc_pin),
  'pin_log_rows',            (select count(*) from sensitive_doc_access_log),
  'helper_exists',           to_regproc('public._sensitive_doc_pin_is_weak') is not null,
  'set_sensitive_doc_pin_md5', md5(pg_get_functiondef('public.set_sensitive_doc_pin(text,text)'::regprocedure))));

-- >>> BEGIN supabase/migrations/20261007222445_weak_pin_guard.sql (inlined byte-for-byte; edit the migration, not this copy)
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
-- <<< END supabase/migrations/20261007222445_weak_pin_guard.sql

select pg_temp.rec('01 after migration', jsonb_build_object(
  'helper_md5', md5(pg_get_functiondef('public._sensitive_doc_pin_is_weak(text)'::regprocedure)),
  'set_sensitive_doc_pin_md5', md5(pg_get_functiondef('public.set_sensitive_doc_pin(text,text)'::regprocedure)),
  'weak_pins_total', (select count(*) from generate_series(0, 999999) i
                      where public._sensitive_doc_pin_is_weak(lpad(i::text, 6, '0')))));

select set_config('dry.n', (select up.id::text from user_profile up join functional_assignment fa on fa.user_email = up.email
                             where up.is_active and up.role <> 'admin' and normalize_role(fa.assigned_role) = 'accounting_manager'
                               and up.department = 'accounting'
                             order by up.id limit 1), true);
select pg_temp.rec('02 actor N picked; existing PIN removed inside this transaction', jsonb_build_object(
  'N_found', current_setting('dry.n') <> '',
  'N_had_pin', exists (select 1 from sensitive_doc_pin where user_id = current_setting('dry.n')::uuid)));
delete from sensitive_doc_pin where user_id = current_setting('dry.n')::uuid;

select set_config('request.jwt.claim.sub', current_setting('dry.n'), true),
       set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.n'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
declare p text;
begin
  foreach p in array array['000000','777777','123456','654321','121212','123123','567890','098765'] loop
    perform pg_temp.rec('10 weak via set_ssn_pin ' || p, public.set_ssn_pin(null, p));
  end loop;
  perform pg_temp.rec('11 weak via set_sensitive_doc_pin 909090', public.set_sensitive_doc_pin(null, '909090'));
  perform pg_temp.rec('12 status after weak tries (nothing stored)', public.get_ssn_pin_status());
  perform pg_temp.rec('13 good PIN 384719', public.set_ssn_pin(null, '384719'));
  perform pg_temp.rec('14 change to weak 123123 with WRONG current PIN', public.set_ssn_pin('000001', '123123'));
  perform pg_temp.rec('15 change to weak 654321 with RIGHT current PIN', public.set_ssn_pin('384719', '654321'));
  perform pg_temp.rec('16 good PIN still opens the Cheema gate', public.verify_ssn_pin('384719'));
  perform pg_temp.rec('17 allowed lookalike 678901 (wrap run not on the list)', public.set_ssn_pin('384719', '678901'));
end $$;
reset role;

select pg_temp.rec('20 tries used by the weak attempts (expect 0)', jsonb_build_object(
  'failed_attempts', (select failed_attempts from sensitive_doc_pin where user_id = current_setting('dry.n')::uuid),
  'locked', (select locked_until is not null from sensitive_doc_pin where user_id = current_setting('dry.n')::uuid)));
select pg_temp.rec('21 log rows written during the run (all rolled back)', (
  select jsonb_object_agg(action, c) from (select action, count(*) c from sensitive_doc_access_log
   where user_id = current_setting('dry.n')::uuid and created_at > now() - interval '5 minutes' group by 1) x));

-- Deliberate error: hands back every row and rolls EVERYTHING back.
do $$ begin
  raise exception 'DRY_RUN_ROLLED_BACK %', (select jsonb_agg(jsonb_build_object('step', step, 'result', result) order by n) from pg_temp._dry);
end $$;
