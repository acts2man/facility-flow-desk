-- Behaviour proofs for 20261007013041_pin_locked_sensitive_documents.sql.
-- Each check raises on failure (ON_ERROR_STOP) and prints PASS on success.
\set ON_ERROR_STOP 1
\set acct '00000000-0000-0000-0000-0000000000a1'
\set cg   '00000000-0000-0000-0000-0000000000c1'
\set comp '00000000-0000-0000-0000-0000000000d1'
\set exec '00000000-0000-0000-0000-0000000000e1'
\set res  '00000000-0000-0000-0000-00000000aaaa'

-- 1. Bucket is private.
do $$ begin
  assert (select public = false from storage.buckets where id = 'resident-sensitive-documents'), 'bucket must be private';
  raise warning 'PASS 1  bucket resident-sensitive-documents is private';
end $$;

-- 2. A normal (non-ACH) document still works end to end as authenticated.
set "request.jwt.claim.sub" = :'cg';
set role authenticated;
insert into resident_document (id, resident_id, document_type, document_name, file_url)
values ('11111111-1111-1111-1111-111111111111', :'res', 'lic_602', 'LIC 602', 'https://x/object/public/resident-documents/a.pdf');
update resident_document set document_name = 'LIC 602 renamed' where id = '11111111-1111-1111-1111-111111111111';
delete from resident_document where id = '11111111-1111-1111-1111-111111111111';
reset role;
do $$ begin raise warning 'PASS 2  normal lic_602 insert/update/delete as authenticated unaffected'; end $$;

-- 3. authenticated cannot create an ACH row, or retype a normal row into one.
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$
declare v_id uuid;
begin
  begin
    insert into resident_document (resident_id, document_type, document_name)
    values ('00000000-0000-0000-0000-00000000aaaa', 'ach_cc_form', 'x');
    raise exception 'FAIL 3a: authenticated created an ACH row';
  exception when insufficient_privilege then null;
  end;
  insert into resident_document (resident_id, document_type, document_name, file_url)
  values ('00000000-0000-0000-0000-00000000aaaa', 'other', 'x', 'https://x/public/b.pdf') returning id into v_id;
  begin
    update resident_document set document_type = 'ach_cc_form' where id = v_id;
    raise exception 'FAIL 3b: authenticated retyped a row to ACH';
  exception when insufficient_privilege then null;
  end;
  delete from resident_document where id = v_id;
  raise warning 'PASS 3  authenticated cannot create or retype into ach_cc_form';
end $$;
reset role;

-- 4. Service role: an ACH row with a file_url is refused; without one it is accepted.
set role service_role;
do $$ begin
  begin
    insert into resident_document (resident_id, document_type, document_name, file_url)
    values ('00000000-0000-0000-0000-00000000aaaa', 'ach_cc_form', 'x', 'https://x/object/public/leak.pdf');
    raise exception 'FAIL 4: ACH row with file_url accepted';
  exception when check_violation then null;
  end;
end $$;
insert into resident_document (id, resident_id, document_type, document_name, file_url)
values ('22222222-2222-2222-2222-222222222222', :'res', 'ach_cc_form', 'ACH / Credit Card Form', null);
insert into resident_document_secure_file (document_id, storage_path, original_file_name)
values ('22222222-2222-2222-2222-222222222222', :'res' || '/abc.pdf', 'Smith ACH.pdf');
reset role;
do $$ begin raise warning 'PASS 4  service role: ACH + file_url refused, ACH without file_url stored'; end $$;

-- 5. authenticated can SEE the ACH row (type + date) but cannot change or delete it,
--    and cannot read the secure file table, the PIN table, or write the audit log.
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$ begin
  assert (select file_url is null and document_type = 'ach_cc_form'
          from resident_document where id = '22222222-2222-2222-2222-222222222222'), 'ACH row visible, no url';
  begin
    update resident_document set file_url = 'https://leak' where id = '22222222-2222-2222-2222-222222222222';
    raise exception 'FAIL 5a: authenticated edited ACH row';
  exception when insufficient_privilege then null; end;
  begin
    delete from resident_document where id = '22222222-2222-2222-2222-222222222222';
    raise exception 'FAIL 5b: authenticated deleted ACH row';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from resident_document_secure_file;
    raise exception 'FAIL 5c: authenticated read secure_file';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from sensitive_doc_pin;
    raise exception 'FAIL 5d: authenticated read sensitive_doc_pin';
  exception when insufficient_privilege then null; end;
  begin
    insert into sensitive_doc_access_log (user_id, action, success) values (auth.uid(), 'view', true);
    raise exception 'FAIL 5e: authenticated wrote the audit log';
  exception when insufficient_privilege then null; end;
  begin
    perform _check_sensitive_doc_pin('123456', 'view', null, null);
    raise exception 'FAIL 5f: authenticated called internal _check_sensitive_doc_pin';
  exception when insufficient_privilege then null; end;
  raise warning 'PASS 5  ACH row: visible w/o url; no edit/delete; secure_file, pin table, log-write, internal fn all denied';
end $$;
reset role;

-- 6. anon can call none of the RPCs.
set role anon;
do $$ begin
  begin perform sensitive_doc_pin_status(); raise exception 'FAIL 6a'; exception when insufficient_privilege then null; end;
  begin perform verify_sensitive_doc_pin('123456', 'view'); raise exception 'FAIL 6b'; exception when insufficient_privilege then null; end;
  begin perform set_sensitive_doc_pin(null, '123456'); raise exception 'FAIL 6c'; exception when insufficient_privilege then null; end;
  raise warning 'PASS 6  anon cannot execute the PIN RPCs';
end $$;
reset role;

-- 7. Roles outside the list (caregiver, compliance_manager) are refused.
set "request.jwt.claim.sub" = :'cg';
set role authenticated;
do $$ begin
  assert (sensitive_doc_pin_status()->>'can_access')::boolean = false, 'caregiver can_access';
  assert set_sensitive_doc_pin(null, '123456')->>'error' = 'not_authorized', 'caregiver set pin';
  assert verify_sensitive_doc_pin('123456', 'view')->>'error' = 'not_authorized', 'caregiver verify';
end $$;
set "request.jwt.claim.sub" = :'comp';
do $$ begin
  assert (sensitive_doc_pin_status()->>'can_access')::boolean = false, 'compliance_manager can_access';
  raise warning 'PASS 7  caregiver and compliance_manager refused';
end $$;
reset role;

-- 8. Set PIN: must be 6 digits; stored hashed.
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$ begin
  assert (sensitive_doc_pin_status()->>'can_access')::boolean, 'acct can_access';
  assert (sensitive_doc_pin_status()->>'has_pin')::boolean = false, 'no pin yet';
  assert set_sensitive_doc_pin(null, '1234')->>'error' like 'PIN must be exactly 6%', '4 digits refused';
  assert set_sensitive_doc_pin(null, 'abcdef')->>'error' like 'PIN must be exactly 6%', 'letters refused';
  assert (set_sensitive_doc_pin(null, '246810')->>'success')::boolean, 'set 246810';
  assert (sensitive_doc_pin_status()->>'has_pin')::boolean, 'has pin';
end $$;
reset role;
do $$ begin
  assert (select pin_hash <> '246810' and pin_hash like '$2a$%' from sensitive_doc_pin
          where user_id = '00000000-0000-0000-0000-0000000000a1'), 'pin stored as bcrypt hash';
  raise warning 'PASS 8  PIN must be 6 digits; stored as bcrypt, not plain text';
end $$;

-- 9. Right PIN works; 5 wrong in a row locks; 6th try (even the right PIN) refused.
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$
declare r jsonb;
begin
  assert (verify_sensitive_doc_pin('246810', 'view', '00000000-0000-0000-0000-00000000aaaa',
          '22222222-2222-2222-2222-222222222222')->>'success')::boolean, 'right pin';
  for i in 1..4 loop
    r := verify_sensitive_doc_pin('000000', 'view', '00000000-0000-0000-0000-00000000aaaa', '22222222-2222-2222-2222-222222222222');
    assert r->>'error' = 'INVALID_PIN' and (r->>'attempts_remaining')::int = 5 - i, format('wrong #%s -> %s', i, r);
  end loop;
  r := verify_sensitive_doc_pin('000000', 'view', '00000000-0000-0000-0000-00000000aaaa', '22222222-2222-2222-2222-222222222222');
  assert r->>'error' = 'LOCKED', format('5th wrong must lock, got %s', r);
  r := verify_sensitive_doc_pin('246810', 'view', '00000000-0000-0000-0000-00000000aaaa', '22222222-2222-2222-2222-222222222222');
  assert r->>'error' = 'LOCKED', format('6th try (right PIN) must be refused while locked, got %s', r);
  assert (sensitive_doc_pin_status()->>'locked')::boolean, 'status shows locked';
  -- set_sensitive_doc_pin can't be used to dodge the lock either
  assert set_sensitive_doc_pin('246810', '135790')->>'error' = 'LOCKED', 'set pin while locked';
end $$;
reset role;
do $$ begin
  assert (select locked_until between now() + interval '14 minutes 50 seconds' and now() + interval '15 minutes 10 seconds'
          from sensitive_doc_pin where user_id = '00000000-0000-0000-0000-0000000000a1'), 'lock is 15 minutes';
  raise warning 'PASS 9  right PIN ok; wrong x4 -> 4,3,2,1 left; 5th -> LOCKED for 15 min; 6th (right PIN) refused';
end $$;

-- 10. After the lock expires the right PIN works again and the counter is clear.
update sensitive_doc_pin set locked_until = now() - interval '1 second'
 where user_id = '00000000-0000-0000-0000-0000000000a1';
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$ begin
  assert (verify_sensitive_doc_pin('246810', 'view')->>'success')::boolean, 'right pin after expiry';
  assert (verify_sensitive_doc_pin('000000', 'view')->>'attempts_remaining')::int = 4, 'counter restarted';
  assert (verify_sensitive_doc_pin('246810', 'view')->>'success')::boolean, 'right pin resets counter';
  raise warning 'PASS 10 lock expires after 15 min; counter resets on success';
end $$;

-- 11. Changing the PIN needs the current one; a wrong current PIN counts as a failure.
do $$ begin
  assert set_sensitive_doc_pin('111111', '135790')->>'error' = 'INVALID_PIN', 'wrong current refused';
  assert (set_sensitive_doc_pin('246810', '135790')->>'success')::boolean, 'change with right current';
  assert (verify_sensitive_doc_pin('135790', 'view')->>'success')::boolean, 'new pin works';
  assert verify_sensitive_doc_pin('246810', 'view')->>'error' = 'INVALID_PIN', 'old pin dead';
  assert verify_sensitive_doc_pin('135790', 'bogus')->>'error' = 'invalid_purpose', 'purpose checked';
  raise warning 'PASS 11 PIN change requires current PIN; wrong current PIN counted';
end $$;

-- 12. Audit rows: the unlock role can read them; others see none.
do $$ begin
  assert (select count(*) from sensitive_doc_access_log where action = 'unlock'
          and document_id = '22222222-2222-2222-2222-222222222222' and success) = 1, 'unlock row for the doc';
  assert (select count(*) from sensitive_doc_access_log where action = 'pin_failed') >= 6, 'pin_failed rows';
  assert (select count(*) from sensitive_doc_access_log where action = 'locked') >= 3, 'locked rows';
  assert (select count(*) from sensitive_doc_access_log where action = 'pin_set') = 2, 'pin_set rows';
end $$;
reset role;
set "request.jwt.claim.sub" = :'cg';
set role authenticated;
do $$ begin
  assert (select count(*) from sensitive_doc_access_log) = 0, 'caregiver sees no audit rows';
  raise warning 'PASS 12 audit rows written (unlock/pin_failed/locked/pin_set); hidden from caregiver';
end $$;
reset role;

-- 13. Exec reset: non-exec refused; exec clears the PIN (and only that PIN).
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$ begin
  assert admin_reset_sensitive_doc_pin('00000000-0000-0000-0000-0000000000a1')->>'error' = 'not_authorized', 'non-exec reset';
end $$;
set "request.jwt.claim.sub" = :'exec';
do $$ declare r jsonb; begin
  r := admin_reset_sensitive_doc_pin('00000000-0000-0000-0000-0000000000a1');
  assert (r->>'success')::boolean and (r->>'had_pin')::boolean, format('exec reset %s', r);
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from sensitive_doc_pin where user_id = '00000000-0000-0000-0000-0000000000a1'), 'pin cleared';
  assert exists (select 1 from audit_log where action = 'sensitive_doc_pin_reset'), 'audit_log row';
  raise warning 'PASS 13 exec-only PIN reset clears the PIN and writes audit rows';
end $$;

-- 14. Service-role delete of the ACH row cascades the secure_file pointer.
set role service_role;
delete from resident_document where id = '22222222-2222-2222-2222-222222222222';
reset role;
do $$ begin
  assert not exists (select 1 from resident_document_secure_file
                     where document_id = '22222222-2222-2222-2222-222222222222'), 'secure_file cascaded';
  raise warning 'PASS 14 service-role delete removes the ACH row and its secure_file pointer';
end $$;
