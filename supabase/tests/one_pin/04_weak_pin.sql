-- Proofs for 20261007222445_weak_pin_guard.sql. The runner passes the shared
-- example list (supabase/tests/one_pin/weak_pin_examples.json) in as :'weak'.
\set ON_ERROR_STOP 1
\set acct '00000000-0000-0000-0000-0000000000a1'
\set cg   '00000000-0000-0000-0000-0000000000c1'
select set_config('test.weak', :'weak', false) is not null as weak_loaded \gset

-- 1. The rule itself agrees with the shared list and with the JS rule's total.
do $$
declare ex jsonb := current_setting('test.weak')::jsonb; p text; n int;
begin
  for p in select jsonb_array_elements_text(v) from jsonb_each(ex->'blocked') e(k, v) loop
    assert public._sensitive_doc_pin_is_weak(p), 'should be weak: ' || p;
  end loop;
  for p in select jsonb_array_elements_text(ex->'allowed') loop
    assert not public._sensitive_doc_pin_is_weak(p), 'should be allowed: ' || p;
  end loop;
  select count(*) into n from generate_series(0, 999999) i
   where public._sensitive_doc_pin_is_weak(lpad(i::text, 6, '0'));
  assert n = (ex->>'total_weak_pins')::int, 'weak total ' || n;
  raise warning 'PASS W1 rule matches the shared list; % of 1,000,000 PINs are weak', n;
end $$;

-- 2. Through the real entry points, as a signed-in user with no PIN yet.
delete from sensitive_doc_pin where user_id = :'acct';
set "request.jwt.claim.sub" = :'acct';
set role authenticated;
do $$
declare ex jsonb := current_setting('test.weak')::jsonb; p text; r jsonb;
begin
  for p in select jsonb_array_elements_text(v) from jsonb_each(ex->'blocked') e(k, v) loop
    r := public.set_sensitive_doc_pin(null, p);
    assert r = '{"error": "PIN_TOO_SIMPLE"}'::jsonb, p || ' -> ' || r::text;
    r := public.set_ssn_pin(null, p);
    assert r = '{"error": "PIN_TOO_SIMPLE"}'::jsonb, 'old name ' || p || ' -> ' || r::text;
  end loop;
  assert public.get_ssn_pin_status()->>'has_pin' = 'false', 'no weak PIN was stored';
  raise warning 'PASS W2 every blocked example refused by set_sensitive_doc_pin AND set_ssn_pin; nothing stored';
  assert public.set_ssn_pin(null, '384719') = '{"success": true}'::jsonb, 'good PIN accepted';
  raise warning 'PASS W3 good PIN 384719 accepted';
  -- Changing to a weak PIN with a WRONG current PIN: refused as too simple
  -- before the current PIN is checked, so no try is used.
  r := public.set_ssn_pin('000001', '123123');
  assert r = '{"error": "PIN_TOO_SIMPLE"}'::jsonb, 'weak change ' || r::text;
  r := public.set_ssn_pin('384719', '654321');
  assert r = '{"error": "PIN_TOO_SIMPLE"}'::jsonb, 'weak change, right current ' || r::text;
  assert public.verify_ssn_pin('384719') = '{"success": true}'::jsonb, 'old PIN still works';
  r := public.set_ssn_pin('384719', '506172');
  assert r = '{"success": true}'::jsonb, 'good change ' || r::text;
  assert public.verify_ssn_pin('506172') = '{"success": true}'::jsonb, 'new PIN works';
end $$;
reset role;
do $$ begin
  assert (select failed_attempts from sensitive_doc_pin where user_id = '00000000-0000-0000-0000-0000000000a1') = 0,
    'a too-simple attempt must not use up a try';
  raise warning 'PASS W4 weak change refused (wrong or right current PIN) without using a try; good change accepted';
end $$;

-- 3. Signed-in users cannot call the helper directly; caregivers still refused first.
set role authenticated;
do $$ begin
  begin
    perform public._sensitive_doc_pin_is_weak('123456');
    raise exception 'FAIL W5: authenticated called the helper';
  exception when insufficient_privilege then null; end;
end $$;
set "request.jwt.claim.sub" = :'cg';
do $$ begin
  assert public.set_ssn_pin(null, '123456') = '{"error": "not_authorized"}'::jsonb, 'caregiver';
  raise warning 'PASS W5 helper not callable by signed-in users; caregiver still not_authorized';
end $$;
reset role;
