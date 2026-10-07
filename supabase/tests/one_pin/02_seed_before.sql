-- Seed the "before" world, after the 15 live function definitions are loaded:
-- two people with an old 4-digit PIN (1234), one encrypted SSN on a staff
-- member's vendor row, an admin_personnel SSN and a facility password.
-- Then prove the LIVE reveal_ssn really works with the old PIN here, so the
-- after-checks are measuring a faithful copy of production.
\set ON_ERROR_STOP 1
set search_path = public, extensions;

update user_profile set department = 'accounting' where email = 'acct@test';
update user_profile set ssn_pin_hash = crypt('1234', gen_salt('bf')), ssn_pin_attempts = 0
 where email in ('acct@test', 'exec@test');

insert into staff (id) values ('00000000-0000-0000-0000-00000000005a');
insert into vendor (id, staff_id, tax_id_encrypted) values
  ('00000000-0000-0000-0000-00000000007e', '00000000-0000-0000-0000-00000000005a',
   encode(pgp_sym_encrypt('123456789', 'test-key-not-the-real-one'), 'base64'));
insert into admin_personnel (id, ssn_encrypted) values
  ('00000000-0000-0000-0000-0000000000ad', encode(pgp_sym_encrypt('987654321', 'test-key-not-the-real-one'), 'base64'));
insert into facility_utility_account (id, facility_id, password_encrypted) values
  ('00000000-0000-0000-0000-0000000000f1', gen_random_uuid(),
   encode(pgp_sym_encrypt('hunter2', 'test-key-not-the-real-one'), 'base64'));

set "request.jwt.claim.sub" = '00000000-0000-0000-0000-0000000000a1';
set role authenticated;
do $$ begin
  assert (select public.reveal_ssn('1234', null, null, null, '00000000-0000-0000-0000-00000000005a'))->>'ssn' = '123456789',
    'BEFORE: live reveal_ssn should work with the old 4-digit PIN';
  assert (select public.get_ssn_pin_status())->>'has_pin' = 'true', 'BEFORE: old status says has_pin';
  raise warning 'BEFORE  live reveal_ssn works with the old 4-digit PIN (fixture is faithful)';
end $$;
reset role;
