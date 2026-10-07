-- LIVE DRY RUN of the one-PIN change. NEVER COMMITS.
--
-- Run as ONE execute_sql call, assembled like this:
--     live_dry_run_checks.sql's PART A
--     + 20261007013041_pin_locked_sensitive_documents.sql
--     + 20261007015640_unified_six_digit_pin.sql
--     + PART B
-- The whole string is one implicit transaction, and PART B ends by raising an
-- exception that carries every result row, so Postgres rolls the lot back:
-- both migrations, the PIN rows, every log row. Nothing is ever committed.
--
-- It acts as two real users picked by ROLE, not by name:
--   E = an active platform admin whose functional role is app_manager (an exec)
--   N = an active non-admin accounting_manager in the accounting department
-- Tax-ID / vendor ids used are random uuids; the SSN revealed is a dummy
-- ('000000000') encrypted inside the transaction. No real record is read
-- for its secret value and no real record is changed.

-- ── PART A (before the migrations) ─────────────────────────────────────────
set local lock_timeout = '5s';
set local statement_timeout = '120s';
create temp table _dry (n serial primary key, step text not null, result jsonb);
grant select, insert on _dry to authenticated;
grant usage on sequence _dry_n_seq to authenticated;
create function pg_temp.rec(p_step text, p_result jsonb) returns void language sql
  as $f$ insert into pg_temp._dry (step, result) values (p_step, p_result) $f$;
grant execute on function pg_temp.rec(text, jsonb) to authenticated;

select pg_temp.rec('00 before: live counts', jsonb_build_object(
  'users_with_ssn_pin_hash', (select count(*) from user_profile where ssn_pin_hash is not null),
  'sensitive_doc_pin_table', to_regclass('public.sensitive_doc_pin')::text,
  'ssn_access_log_rows',     (select count(*) from ssn_access_log),
  'live_max_version',        (select max(version) from supabase_migrations.schema_migrations)));

-- ── (the two migration files are inserted here) ────────────────────────────
-- @@MIGRATIONS@@

-- ── PART B (after the migrations, still inside the same transaction) ───────
select pg_temp.rec('01 after migrations: old PINs cleared', jsonb_build_object(
  'users_with_ssn_pin_hash',     (select count(*) from user_profile where ssn_pin_hash is not null),
  'users_with_attempts_or_lock', (select count(*) from user_profile where coalesce(ssn_pin_attempts,0) <> 0 or ssn_pin_locked_until is not null),
  'pin_cleared_log_rows',        (select count(*) from ssn_access_log where action = 'pin_cleared_for_6_digit_pin'),
  'sensitive_doc_pin_rows',      (select count(*) from sensitive_doc_pin),
  'ssn_access_log_rows',         (select count(*) from ssn_access_log)));

select pg_temp.rec('02 function md5s after migration', (
  select jsonb_object_agg(p.proname || '__' || p.pronargs, md5(pg_get_functiondef(p.oid)))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('edit_ssn','reveal_ssn','save_staff_tax_id','save_vendor_tax_id','reveal_admin_secret','save_admin_secret','reveal_facility_credential','save_facility_credential','verify_ssn_pin','get_ssn_pin_status','set_ssn_pin','admin_reset_ssn_pin','_check_sensitive_doc_pin','sensitive_doc_pin_status','set_sensitive_doc_pin','verify_sensitive_doc_pin','admin_reset_sensitive_doc_pin','_can_access_sensitive_docs','_guard_pin_locked_resident_document')));

-- Pick E and N by role; keep ids in transaction-local settings.
select set_config('dry.e', (select up.id::text from user_profile up join functional_assignment fa on fa.user_email = up.email
                             where up.is_active and up.role = 'admin' and normalize_role(fa.assigned_role) = 'app_manager'
                             order by up.id limit 1), true);
select set_config('dry.n', (select up.id::text from user_profile up join functional_assignment fa on fa.user_email = up.email
                             where up.is_active and up.role <> 'admin' and normalize_role(fa.assigned_role) = 'accounting_manager'
                               and up.department = 'accounting'
                             order by up.id limit 1), true);
select set_config('dry.enc', (select encode(extensions.pgp_sym_encrypt('000000000', decrypted_secret), 'base64')
                                from vault.decrypted_secrets where name = 'ssn_enc_key'), true);
select pg_temp.rec('03 actors picked', jsonb_build_object('E_found', current_setting('dry.e') <> '', 'N_found', current_setting('dry.n') <> ''));

-- Become N.
select set_config('request.jwt.claim.sub', current_setting('dry.n'), true),
       set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.n'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$
declare enc text := current_setting('dry.enc'); v uuid := gen_random_uuid();
begin
  perform pg_temp.rec('10 N no PIN: get_ssn_pin_status', public.get_ssn_pin_status());
  perform pg_temp.rec('11 N no PIN: old 4-digit via verify_ssn_pin (Cheema gate)', public.verify_ssn_pin('1234'));
  perform pg_temp.rec('12 N no PIN: old 4-digit via reveal_ssn', public.reveal_ssn('1234', enc));
  perform pg_temp.rec('13 N no PIN: ACH gate verify_sensitive_doc_pin', public.verify_sensitive_doc_pin('1234', 'view'));
  perform pg_temp.rec('14 N set_ssn_pin with 4 digits', public.set_ssn_pin(null, '1234'));
  perform pg_temp.rec('15 N set_ssn_pin with 6 digits', public.set_ssn_pin(null, '864213'));
  perform pg_temp.rec('16 N status after set', public.get_ssn_pin_status());
  perform pg_temp.rec('17 N old 4-digit PIN after set (reveal_ssn)', public.reveal_ssn('1234', enc));
  perform pg_temp.rec('18 N right PIN: Cheema gate verify_ssn_pin', public.verify_ssn_pin('864213', null, gen_random_uuid()));
  perform pg_temp.rec('19 N right PIN: ACH gate verify_sensitive_doc_pin', public.verify_sensitive_doc_pin('864213', 'view'));
  perform pg_temp.rec('20 N right PIN: reveal_ssn (dummy 000000000)', public.reveal_ssn('864213', enc));
  -- Shared lockout: one wrong try on each of five different gates.
  perform pg_temp.rec('21 N wrong #1 ACH gate',            public.verify_sensitive_doc_pin('000000', 'view'));
  perform pg_temp.rec('22 N wrong #2 Cheema gate',         public.verify_ssn_pin('000000'));
  perform pg_temp.rec('23 N wrong #3 reveal_ssn',          public.reveal_ssn('000000', enc));
  perform pg_temp.rec('24 N wrong #4 save_vendor_tax_id',  public.save_vendor_tax_id('000000', v, '000000000', 'ssn'));
  perform pg_temp.rec('25 N wrong #5 edit_ssn',            public.edit_ssn('000000', '000000000'));
  -- Locked: the RIGHT PIN is now refused everywhere.
  perform pg_temp.rec('26 N locked, right PIN: reveal_ssn',          public.reveal_ssn('864213', enc));
  perform pg_temp.rec('27 N locked, right PIN: save_vendor_tax_id',  public.save_vendor_tax_id('864213', v, '000000000', 'ssn'));
  perform pg_temp.rec('28 N locked, right PIN: Cheema gate',         public.verify_ssn_pin('864213'));
  perform pg_temp.rec('29 N locked, right PIN: ACH gate',            public.verify_sensitive_doc_pin('864213', 'view'));
  perform pg_temp.rec('30 N locked: status',                         public.get_ssn_pin_status());
  perform pg_temp.rec('31 N (not exec) tries admin_reset_ssn_pin on E', public.admin_reset_ssn_pin(current_setting('dry.e')::uuid));
end $$;

-- Become E (exec) and reset N.
reset role;
select set_config('request.jwt.claim.sub', current_setting('dry.e'), true),
       set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.e'), 'role', 'authenticated')::text, true);
set local role authenticated;
do $$ begin
  perform pg_temp.rec('40 E admin_reset_ssn_pin(N)', public.admin_reset_ssn_pin(current_setting('dry.n')::uuid) - 'email');
  perform pg_temp.rec('41 E own status (old PIN cleared, none set)', public.get_ssn_pin_status());
end $$;

-- Back to N: the reset cleared PIN and lockout.
reset role;
select set_config('request.jwt.claim.sub', current_setting('dry.n'), true),
       set_config('request.jwt.claims', json_build_object('sub', current_setting('dry.n'), 'role', 'authenticated')::text, true);
set local role authenticated;
do $$ begin
  perform pg_temp.rec('50 N status after reset', public.get_ssn_pin_status());
  perform pg_temp.rec('51 N reveal_ssn after reset (old PIN gone too)', public.reveal_ssn('864213', current_setting('dry.enc')));
end $$;
reset role;

select pg_temp.rec('60 log rows written during the run (all rolled back)', jsonb_build_object(
  'sensitive_doc_access_log', (select jsonb_object_agg(action, c) from (select action, count(*) c from sensitive_doc_access_log group by 1) x),
  'ssn_access_log_new_rows',  (select count(*) from ssn_access_log) - (select (result->>'ssn_access_log_rows')::int from pg_temp._dry where step like '00%'),
  'audit_log_pin_resets',     (select count(*) from audit_log where action = 'sensitive_doc_pin_reset' and occurred_at > now() - interval '5 minutes')));

-- Deliberate error: hands back every row and rolls EVERYTHING back.
do $$ begin
  raise exception 'DRY_RUN_ROLLED_BACK %', (select jsonb_agg(jsonb_build_object('step', step, 'result', result) order by n) from pg_temp._dry);
end $$;
