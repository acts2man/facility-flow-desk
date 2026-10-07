-- Behaviour proofs for 20261007021931_unified_six_digit_pin.sql.
-- Each block raises on failure (ON_ERROR_STOP) and prints PASS on success.
\set ON_ERROR_STOP 1
\set acct  '00000000-0000-0000-0000-0000000000a1'
\set cg    '00000000-0000-0000-0000-0000000000c1'
\set exec  '00000000-0000-0000-0000-0000000000e1'
\set staff '00000000-0000-0000-0000-00000000005a'
\set vend  '00000000-0000-0000-0000-00000000007e'

-- 1. Old 4-digit PINs are gone from user_profile, and why is on record.
do $$ begin
  assert (select count(*) from user_profile
           where ssn_pin_hash is not null or coalesce(ssn_pin_attempts,0) <> 0 or ssn_pin_locked_until is not null) = 0,
    'old PIN columns must all be cleared';
  assert (select count(*) from ssn_access_log where action = 'pin_cleared_for_6_digit_pin') = 2,
    'one pin_cleared row per person who had a PIN';
  raise warning 'PASS 1  old 4-digit PIN columns cleared for both holders; 2 ssn_access_log rows record it';
end $$;

-- 2. Someone with no PIN yet: status says so, every gate says PIN_NOT_SET,
--    and an old 4-digit PIN cannot be set again.
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$
declare s jsonb := public.get_ssn_pin_status();
begin
  assert (select array_agg(k order by k) from jsonb_object_keys(s) k) = array['can_access','has_pin','locked','locked_until'],
    'get_ssn_pin_status keys changed: ' || s::text;
  assert s->>'can_access' = 'true' and s->>'has_pin' = 'false' and s->>'locked' = 'false', s::text;
  assert public.reveal_ssn('1234', null, null, null, '00000000-0000-0000-0000-00000000005a')->>'error' = 'PIN_NOT_SET', 'reveal_ssn';
  assert public.verify_ssn_pin('1234')->>'error' = 'PIN_NOT_SET', 'verify_ssn_pin';
  assert public.verify_sensitive_doc_pin('1234', 'view')->>'error' = 'PIN_NOT_SET', 'verify_sensitive_doc_pin';
  assert public.save_vendor_tax_id('1234', '00000000-0000-0000-0000-00000000007e', '111223333', 'ssn')->>'error' = 'PIN_NOT_SET', 'vendor tax id';
  assert public.set_ssn_pin(null, '1234')->>'error' = 'PIN must be exactly 6 digits', 'set_ssn_pin 4 digits';
  raise warning 'PASS 2  no PIN: status has_pin=false; SSN, doc, ACH, tax-ID gates all PIN_NOT_SET; 4-digit set refused';
end $$;

-- 3. Set the ONE PIN through the old name; it lands in sensitive_doc_pin.
do $$ begin
  assert public.set_ssn_pin(null, '246810') = '{"success": true}'::jsonb, 'set_ssn_pin shape';
  assert public.get_ssn_pin_status()->>'has_pin' = 'true', 'has_pin after set';
  raise warning 'PASS 3  set_ssn_pin(6 digits) -> {"success": true}; status has_pin=true';
end $$;
reset role;
do $$ begin
  assert (select count(*) from sensitive_doc_pin where user_id = '00000000-0000-0000-0000-0000000000a1') = 1, 'one PIN row';
  assert (select ssn_pin_hash is null from user_profile where id = '00000000-0000-0000-0000-0000000000a1'), 'nothing in user_profile';
  raise warning 'PASS 3b PIN stored only in sensitive_doc_pin, user_profile.ssn_pin_hash still null';
end $$;

-- 4. The one PIN opens everything; the old 4-digit PIN opens nothing.
set role authenticated;
do $$
declare r jsonb;
begin
  r := public.reveal_ssn('246810', null, null, null, '00000000-0000-0000-0000-00000000005a');
  assert r = '{"ssn": "123456789"}'::jsonb, 'reveal_ssn ' || r::text;
  r := public.edit_ssn('246810', '555-66-7777');
  assert r->>'last4' = '7777' and r ? 'encrypted', 'edit_ssn ' || r::text;
  r := public.save_staff_tax_id('246810', '00000000-0000-0000-0000-00000000005a', '111223333', 'ssn');
  assert r->>'success' = 'true' and r->>'last4' = '3333', 'save_staff_tax_id ' || r::text;
  r := public.save_vendor_tax_id('246810', '00000000-0000-0000-0000-00000000007e', '123456789', 'ssn');
  assert r->>'success' = 'true', 'save_vendor_tax_id ' || r::text;
  -- The 3-arg reveal / 4-arg save overloads can't be reached by name (the
  -- newer overload's p_field default makes every such call ambiguous, in live
  -- too); the app always passes p_field. Prove that, then test what it calls.
  begin
    r := public.reveal_facility_credential('246810', 'utility', '00000000-0000-0000-0000-0000000000f1');
    raise exception 'FAIL 4: 3-arg reveal_facility_credential became callable';
  exception when ambiguous_function then null; end;
  r := public.reveal_facility_credential('246810', 'utility', '00000000-0000-0000-0000-0000000000f1', 'password');
  assert r = '{"password": "hunter2"}'::jsonb, 'reveal_facility_credential/4 ' || r::text;
  r := public.save_facility_credential('246810', 'utility', '00000000-0000-0000-0000-0000000000f1', 'hunter3', 'password');
  assert r = '{"ok": true}'::jsonb, 'save_facility_credential/5 password ' || r::text;
  r := public.save_facility_credential('246810', 'utility', '00000000-0000-0000-0000-0000000000f1', 'q&a', 'security_qa');
  assert r = '{"ok": true}'::jsonb, 'save_facility_credential/5 security_qa ' || r::text;
  r := public.reveal_facility_credential('246810', 'utility', '00000000-0000-0000-0000-0000000000f1', 'password');
  assert r = '{"password": "hunter3"}'::jsonb, 'saved value readable ' || r::text;
  r := public.verify_ssn_pin('246810', null, '00000000-0000-0000-0000-00000000d0c1');
  assert r = '{"success": true}'::jsonb, 'verify_ssn_pin ' || r::text;
  r := public.verify_sensitive_doc_pin('246810', 'view');
  assert r = '{"success": true}'::jsonb, 'verify_sensitive_doc_pin ' || r::text;
  raise warning 'PASS 4  one 6-digit PIN opens SSN reveal/edit, staff+vendor tax ID, credentials (reveal+save, as the app calls them), Cheema/W-9 gate, ACH gate';

  r := public.reveal_ssn('1234', null, null, null, '00000000-0000-0000-0000-00000000005a');
  assert r = '{"error": "INVALID_PIN", "attempts_remaining": 4}'::jsonb, 'old PIN ' || r::text;
  r := public.verify_sensitive_doc_pin('246810', 'view');   -- right PIN resets the counter
  raise warning 'PASS 5  old 4-digit PIN 1234 refused: {"error": "INVALID_PIN", "attempts_remaining": 4}';
end $$;
reset role;
do $$ begin
  assert (select count(*) from ssn_access_log where action = 'pin_failed' and user_id = '00000000-0000-0000-0000-0000000000a1') = 1,
    'the wrong PIN still writes its own pin_failed row to ssn_access_log';
  assert (select count(*) from ssn_access_log where action = 'reveal' and success and document_id = '00000000-0000-0000-0000-00000000d0c1') = 1,
    'verify_ssn_pin still writes the reveal row with document_id';
  assert (select count(*) from credential_access_log where action like 'save%' and success) = 2, 'credential saves logged';
  raise warning 'PASS 5b ssn_access_log / credential_access_log rows written exactly as before';
end $$;

-- 6. ONE shared lockout: 5 wrong tries spread over five different gates lock
--    all of them, including the ACH gate, even with the right PIN.
set role authenticated;
do $$
declare r jsonb;
begin
  r := public.verify_sensitive_doc_pin('000000', 'view');                      -- ACH
  assert r = '{"error": "INVALID_PIN", "attempts_remaining": 4}'::jsonb, '1 ' || r::text;
  r := public.verify_ssn_pin('000000');                                         -- Cheema / W-9
  assert r = '{"error": "INVALID_PIN", "attempts_remaining": 3}'::jsonb, '2 ' || r::text;
  r := public.reveal_ssn('000000', null, null, null, '00000000-0000-0000-0000-00000000005a');
  assert r = '{"error": "INVALID_PIN", "attempts_remaining": 2}'::jsonb, '3 ' || r::text;
  r := public.reveal_facility_credential('000000', 'utility', '00000000-0000-0000-0000-0000000000f1', 'password');
  assert r = '{"error": "INVALID_PIN", "attempts_remaining": 1}'::jsonb, '4 ' || r::text;
  r := public.save_vendor_tax_id('000000', '00000000-0000-0000-0000-00000000007e', '123456789', 'ssn');
  assert r->>'error' = 'LOCKED' and r ? 'locked_until' and not r ? 'attempt_failed', '5 ' || r::text;

  assert public.reveal_ssn('246810', null, null, null, '00000000-0000-0000-0000-00000000005a')->>'error' = 'LOCKED', 'reveal_ssn right PIN while locked';
  assert public.save_vendor_tax_id('246810', '00000000-0000-0000-0000-00000000007e', '123456789', 'ssn')->>'error' = 'LOCKED', 'save_vendor_tax_id right PIN while locked';
  assert public.verify_ssn_pin('246810')->>'error' = 'LOCKED', 'Cheema gate while locked';
  assert public.verify_sensitive_doc_pin('246810', 'view')->>'error' = 'LOCKED', 'ACH gate while locked';
  assert public.set_ssn_pin('246810', '135791')->>'error' = 'LOCKED', 'PIN change while locked';
  assert public.get_ssn_pin_status()->>'locked' = 'true', 'status locked';
  raise warning 'PASS 6  5 wrong tries across ACH, Cheema, SSN, credential, vendor tax-ID gates -> LOCKED; right PIN then refused by reveal_ssn, save_vendor_tax_id, Cheema, ACH, PIN change';
end $$;
reset role;
do $$ begin
  assert (select locked_until between now() + interval '14 minutes' and now() + interval '15 minutes 1 second'
            from sensitive_doc_pin where user_id = '00000000-0000-0000-0000-0000000000a1'), 'lock is 15 minutes';
  raise warning 'PASS 6b lock lasts 15 minutes';
end $$;

-- 7. ONE reset (old name -> shared reset): exec only; clears PIN and lock.
set role authenticated;
do $$ begin
  assert public.admin_reset_ssn_pin('00000000-0000-0000-0000-0000000000a1') = '{"error": "not_authorized"}'::jsonb, 'non-exec reset';
end $$;
set "request.jwt.claim.sub" = :'exec';
do $$
declare r jsonb := public.admin_reset_ssn_pin('00000000-0000-0000-0000-0000000000a1');
begin
  assert (select array_agg(k order by k) from jsonb_object_keys(r) k) = array['email','had_pin','success'], 'reset keys ' || r::text;
  assert r->>'success' = 'true' and r->>'had_pin' = 'true' and r->>'email' = 'acct@test', r::text;
  raise warning 'PASS 7  admin_reset_ssn_pin: non-exec refused; exec -> {success, email, had_pin:true}';
end $$;
set "request.jwt.claim.sub" = :'acct';
do $$
declare s jsonb := public.get_ssn_pin_status();
begin
  assert s->>'has_pin' = 'false' and s->>'locked' = 'false', 'reset cleared PIN + lock ' || s::text;
  assert public.reveal_ssn('246810', null, null, null, '00000000-0000-0000-0000-00000000005a')->>'error' = 'PIN_NOT_SET', 'needs new PIN';
  raise warning 'PASS 7b after reset: has_pin=false, locked=false, gates say PIN_NOT_SET until a new PIN is set';
end $$;
reset role;
do $$ begin
  assert (select count(*) from audit_log where action = 'sensitive_doc_pin_reset') = 1, 'one audit_log row per reset';
  raise warning 'PASS 7c exactly one audit_log row for the reset';
end $$;

-- 8. Admin Personnel secrets (exec) use the same PIN.
set "request.jwt.claim.sub" = :'exec';
set role authenticated;
do $$
declare r jsonb;
begin
  assert public.set_ssn_pin(null, '112233')->>'success' = 'true', 'exec sets PIN';
  r := public.reveal_admin_secret('112233', '00000000-0000-0000-0000-0000000000ad', 'ssn');
  assert r = '{"value": "987654321"}'::jsonb, 'reveal_admin_secret ' || r::text;
  r := public.save_admin_secret('112233', '00000000-0000-0000-0000-0000000000ad', 'ssn', '111-22-4444');
  assert r = '{"ok": true, "last4": "4444"}'::jsonb, 'save_admin_secret ' || r::text;
  r := public.reveal_admin_secret('1234', '00000000-0000-0000-0000-0000000000ad', 'ssn');
  assert r = '{"error": "INVALID_PIN", "attempts_remaining": 4}'::jsonb, 'exec old PIN ' || r::text;
  raise warning 'PASS 8  Admin Personnel reveal/save use the one PIN; exec''s old 1234 refused';
end $$;
reset role;

-- 9. Who may not: caregiver and anon.
set "request.jwt.claim.sub" = :'cg';
set role authenticated;
do $$ begin
  assert public.get_ssn_pin_status()->>'can_access' = 'false', 'caregiver can_access';
  assert public.set_ssn_pin(null, '123456') = '{"error": "not_authorized"}'::jsonb, 'caregiver set';
  assert public.reveal_ssn('123456')->>'error' = 'not_authorized', 'caregiver reveal';
  assert public.verify_ssn_pin('123456')->>'error' = 'not_authorized', 'caregiver verify';
  raise warning 'PASS 9  caregiver: can_access=false, set/reveal/verify not_authorized';
end $$;
reset role;
reset "request.jwt.claim.sub";
set role anon;
do $$ begin
  assert public.get_ssn_pin_status()->>'can_access' = 'false', 'anon status';
  assert public.reveal_ssn('123456')->>'error' = 'not_authorized', 'anon reveal';
  begin
    perform public._check_sensitive_doc_pin('123456', 'x', null, null);
    raise exception 'FAIL 9b: anon ran the internal check';
  exception when insufficient_privilege then null; end;
  raise warning 'PASS 9b anon: status can_access=false, reveal not_authorized, internal check denied';
end $$;
reset role;
set role authenticated;
do $$ begin
  begin
    perform public._check_sensitive_doc_pin('123456', 'x', null, null);
    raise exception 'FAIL 9c: authenticated ran the internal check';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.sensitive_doc_pin;
    raise exception 'FAIL 9c: authenticated read sensitive_doc_pin';
  exception when insufficient_privilege then null; end;
  raise warning 'PASS 9c authenticated cannot call the internal check or read sensitive_doc_pin';
end $$;
reset role;

-- 10. Lock expiry still works through an old name.
set "request.jwt.claim.sub" = :'exec';
reset role;
update sensitive_doc_pin set locked_until = now() - interval '1 second', failed_attempts = 0
 where user_id = '00000000-0000-0000-0000-0000000000e1';
set role authenticated;
do $$ begin
  assert public.verify_ssn_pin('112233') = '{"success": true}'::jsonb, 'after expiry';
  raise warning 'PASS 10 expired lock no longer blocks';
end $$;
reset role;
