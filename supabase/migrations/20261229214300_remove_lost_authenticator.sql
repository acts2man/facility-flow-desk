-- Owner decision 2026-12-29 (decision card in the project thread): an Administrator Overseer got a new phone and her
-- authenticator app was only on the old one, so she cannot pass the sign-in code step. The CRM has no admin reset for
-- the second sign-in step, so this removes exactly her one lost authenticator factor.
-- Effect: at her next sign-in, after the password, PreAuthBoot finds no factor and opens ForceMfaEnroll, where she scans a
-- new QR code with the new phone. Nothing else about her login, roles, homes or data changes.
-- Guarded: deletes only the one factor with this id AND this user id AND type totp AND created on 2026-12-16 (Pacific),
-- read on live 2026-12-29 (the login has exactly one factor). If anything differs, nothing is deleted. Its two old
-- auth.mfa_challenges rows go with it (ON DELETE CASCADE). Re-running is a no-op.
-- No rollback: a lost authenticator secret cannot be restored; she enrolls a new one.
do $$
declare v_n integer;
begin
  delete from auth.mfa_factors f
   where f.id = '0ecd3d82-e78c-45e6-9272-82cd3771eb01'
     and f.user_id = 'afda7cd9-f4ac-4a54-9bdd-754637a61da6'
     and f.factor_type::text = 'totp'
     and (f.created_at at time zone 'America/Los_Angeles')::date = date '2026-12-16';
  get diagnostics v_n = row_count;
  raise notice 'lost authenticator factors removed: %', v_n;
end $$;
