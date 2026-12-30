-- Behaviour proof for 20261231124500_tax_info_request_links.sql.
-- Every check is an assert; the first failure stops the run.
\set ON_ERROR_STOP 1
insert into public.user_profile values
  ('00000000-0000-0000-0000-00000000000a', 'fin@x.test', true, true, true),   -- finance + SSN seat
  ('00000000-0000-0000-0000-00000000000b', 'fin2@x.test', true, true, false), -- finance, no SSN seat
  ('00000000-0000-0000-0000-00000000000c', 'cg@x.test', true, false, false),  -- caregiver
  ('00000000-0000-0000-0000-00000000000d', 'old@x.test', false, true, true);  -- inactive
insert into public.staff (id, first_name, last_name, contact_email) values
  ('10000000-0000-0000-0000-000000000001', 'Ana', 'García-López', 'ana@x.test'),
  ('10000000-0000-0000-0000-000000000002', 'Ben', 'Stone', null);
insert into public.vendor (id, name, staff_id, contact_email) values
  ('20000000-0000-0000-0000-000000000001', 'Ana Garcia', '10000000-0000-0000-0000-000000000001', 'ana@x.test'),
  ('20000000-0000-0000-0000-000000000002', 'Ben Stone', '10000000-0000-0000-0000-000000000002', null);
insert into public.vendor (id, name, legal_name) values
  ('20000000-0000-0000-0000-000000000003', 'Oak Rentals', 'Oak Rentals LLC');
-- Ben already has a tax ID on file (123-45-6780 encrypted the save_staff_tax_id way).
update public.vendor set tax_id_encrypted = encode(extensions.pgp_sym_encrypt('123456780','test-key-not-secret'),'base64'),
  tax_id_last4 = '6780', tax_id_type = 'ssn' where id = '20000000-0000-0000-0000-000000000002';
insert into public.fx_filing values
  ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Ana Garcia','nec',5000,true,false,false,null,null,null,null,null),
  ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','Ben Stone','nec',3000,true,false,true,null,null,null,null,null),
  ('20000000-0000-0000-0000-000000000003',null,'Oak Rentals','misc_rent',24000,true,true,true,'Oak Rentals LLC','1 Main St','Sacramento','CA','95814');

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(u::text, ''), false) $$;

-- 1. Tables are closed to every client role.
do $$ begin
  assert not has_table_privilege('anon','public.tax_info_request','select'), 'anon select request';
  assert not has_table_privilege('authenticated','public.tax_info_request','select'), 'auth select request';
  assert not has_table_privilege('authenticated','public.tax_info_submission','select'), 'auth select submission';
  assert not has_table_privilege('authenticated','public.tax_info_submission','insert'), 'auth insert submission';
  assert (select relrowsecurity from pg_class where oid='public.tax_info_request'::regclass), 'rls request';
  assert (select relrowsecurity from pg_class where oid='public.tax_info_submission'::regclass), 'rls submission';
  assert not (select public from storage.buckets where id='tax-info-w9'), 'bucket private';
  -- Portal functions: service_role only.
  assert not has_function_privilege('anon','public.tax_info_portal_submit(jsonb)','execute'), 'anon portal submit';
  assert not has_function_privilege('authenticated','public.tax_info_portal_submit(jsonb)','execute'), 'auth portal submit';
  assert not has_function_privilege('authenticated','public.tax_info_portal_open(text)','execute'), 'auth portal open';
  assert not has_function_privilege('authenticated','public.tax_info_portal_check_name(text,text)','execute'), 'auth portal name';
  assert has_function_privilege('service_role','public.tax_info_portal_submit(jsonb)','execute'), 'svc portal submit';
  -- Office functions: never anon; internal helpers: nobody.
  assert not has_function_privilege('anon','public.tax_info_missing_list(integer)','execute'), 'anon list';
  assert not has_function_privilege('anon','public.tax_info_request_create(uuid,boolean)','execute'), 'anon create';
  assert not has_function_privilege('anon','public.tax_info_review_decide(uuid,boolean,text,text)','execute'), 'anon decide';
  assert not has_function_privilege('authenticated','public.tax_info__apply(uuid,uuid,text,text)','execute'), 'auth apply';
  assert not has_function_privilege('authenticated','public.tax_info__name_keys(uuid,uuid)','execute'), 'auth name keys';
  assert not has_function_privilege('authenticated','public.tax_info__log_office(text,uuid,uuid)','execute'), 'auth log office';
  raise notice 'PASS 1 grants and RLS';
end $$;

-- 2. Seats without finance access, or inactive, are refused.
set role authenticated;
do $$ declare u uuid; begin
  foreach u in array array['00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-00000000000d']::uuid[] loop
    perform pg_temp.as_user(u);
    begin perform public.tax_info_missing_list(2026); assert false, 'list not refused';
    exception when insufficient_privilege then null; end;
    begin perform public.tax_info_request_create('20000000-0000-0000-0000-000000000001', false); assert false, 'create not refused';
    exception when insufficient_privilege then null; end;
    begin perform public.tax_info_review_list(); assert false, 'review list not refused';
    exception when insufficient_privilege then null; end;
  end loop;
  perform pg_temp.as_user(null);
  begin perform public.tax_info_missing_list(2026); assert false, 'no-login list not refused';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS 2 refusals';
end $$;

-- 3. Finance seat: list, dry run writes nothing, real link once.
do $$ declare n int; j jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
  select count(*) into n from public.tax_info_missing_list(2026);
  assert n = 3, 'list rows ' || n;
  assert (select complete from public.tax_info_missing_list(2026) where vendor_id='20000000-0000-0000-0000-000000000003'), 'oak complete';
  assert not (select complete from public.tax_info_missing_list(2026) where vendor_id='20000000-0000-0000-0000-000000000001'), 'ana missing';
  assert (select has_email and not has_login from public.tax_info_missing_list(2026) where vendor_id='20000000-0000-0000-0000-000000000001'), 'ana reach';
  j := public.tax_info_request_create('20000000-0000-0000-0000-000000000001');
  assert (j->>'dry_run')::boolean, 'default is dry run';
  raise notice 'PASS 3 list + dry run';
end $$;
reset role;
do $$ begin assert (select count(*) from public.tax_info_request) = 0, 'dry run wrote'; end $$;

-- Real links, made as the finance seat. Tokens kept in a temp table for the test.
create temp table tok (who text, token text);
grant all on tok to authenticated, service_role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
insert into tok select 'ana', public.tax_info_request_create('20000000-0000-0000-0000-000000000001', false)->>'token';
insert into tok select 'ana_old', public.tax_info_request_create('20000000-0000-0000-0000-000000000001', false)->>'token';
insert into tok select 'ben', public.tax_info_request_create('20000000-0000-0000-0000-000000000002', false)->>'token';
reset role;
do $$ begin
  assert (select count(*) from public.tax_info_request where vendor_id='20000000-0000-0000-0000-000000000001' and revoked_at is null) = 1, 'one open link per payee';
  assert (select count(*) from public.tax_info_request where token_hash in (select token from tok)) = 0, 'raw token stored';
  assert (select bool_and(token ~ '^[0-9a-f]{48}$') from tok), 'token shape';
  raise notice 'PASS 4 link made, only hash stored, old link replaced';
end $$;
-- 'ana' was replaced by 'ana_old' (the second call); keep the live one as 'ana'.
delete from tok where who = 'ana'; update tok set who = 'ana' where who = 'ana_old';

create function pg_temp.h(w text) returns text language sql as
  $$ select encode(extensions.digest((select token from tok where who = w), 'sha256'), 'hex') $$;
create function pg_temp.form(w text, extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('token_hash', pg_temp.h(w), 'last_name', 'Garcia', 'legal_name', 'Ana Garcia Lopez',
    'classification', 'individual', 'tin_type', 'ssn', 'tin', '223-45-6789', 'street', '9 Elm St',
    'city', 'Galt', 'state', 'ca', 'zip', '956321234', 'certified', true, 'signature_name', 'ana garcía lópez',
    'cert_version', 'w9-2024-03', 'cert_text', 'Under penalties of perjury...', 'ip', '203.0.113.5') || extra $$;

-- 5. Portal as the service role.
set role service_role;
do $$ declare j jsonb; begin
  j := public.tax_info_portal_open(pg_temp.h('ana'));
  assert j->>'state' = 'open', 'open state';
  assert (select array_agg(k order by k) from jsonb_object_keys(j) k) = array['state'], 'open returns only state: ' || j::text;
  assert public.tax_info_portal_open(repeat('0',64))->>'state' = 'not_found', 'unknown token';
  -- accent and hyphen folded; either surname part works
  assert (public.tax_info_portal_check_name(pg_temp.h('ana'), 'garcia')->>'ok')::boolean, 'garcia';
  assert not (public.tax_info_portal_check_name(pg_temp.h('ana'), 'garcia')->>'is_business')::boolean, 'staff is not business';
  assert public.tax_info_portal_check_name(pg_temp.h('ana'), 'Ana')->>'error' = 'name_mismatch', 'first name refused';
  assert (public.tax_info_portal_check_name(pg_temp.h('ana'), 'LÓPEZ')->>'ok')::boolean, 'lopez';
  -- validation
  assert public.tax_info_portal_submit(pg_temp.form('ana','{"tin":"111111111"}'))->>'error' = 'tin_invalid', 'fake tin';
  assert public.tax_info_portal_submit(pg_temp.form('ana','{"tin":"666123456"}'))->>'error' = 'ssn_invalid', '666';
  assert public.tax_info_portal_submit(pg_temp.form('ana','{"tin_type":"itin","tin":"223456789"}'))->>'error' = 'itin_invalid', 'itin';
  assert public.tax_info_portal_submit(pg_temp.form('ana','{"zip":"9563"}'))->>'error' = 'zip_invalid', 'zip';
  assert public.tax_info_portal_submit(pg_temp.form('ana','{"certified":false}'))->>'error' = 'signature_required', 'cert';
  assert public.tax_info_portal_submit(pg_temp.form('ana','{"signature_name":"Someone Else"}'))->>'error' = 'signature_must_match_name', 'sig';
  -- good one
  j := public.tax_info_portal_submit(pg_temp.form('ana','{}'));
  assert j->>'outcome' = 'needs_review', 'first tax ID held: ' || j::text;
  assert public.tax_info_portal_open(pg_temp.h('ana'))->>'state' = 'used', 'used once';
  assert public.tax_info_portal_submit(pg_temp.form('ana','{}'))->>'error' = 'link_not_open', 'second submit refused';
  raise notice 'PASS 5 portal open / name / validation / submit';
end $$;
reset role;
do $$ begin
  assert (select tax_id_last4 is null and legal_name is null from public.vendor where id='20000000-0000-0000-0000-000000000001'), 'first tax ID not used before review';
  assert (select review_reason from public.tax_info_submission where vendor_id='20000000-0000-0000-0000-000000000001') like 'first tax ID%', 'reason';
end $$;
set role authenticated;
do $$ declare s uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
  select submission_id into s from public.tax_info_review_list() where vendor_id = '20000000-0000-0000-0000-000000000001';
  assert public.tax_info_review_decide(s, true, '246810')->>'decision' = 'applied', 'office confirms first tax ID';
end $$;
reset role;
do $$ declare v public.vendor%rowtype; begin
  select * into v from public.vendor where id = '20000000-0000-0000-0000-000000000001';
  assert v.legal_name = 'Ana Garcia Lopez' and v.tax_id_type = 'ssn' and v.tax_id_last4 = '6789', 'vendor tax fields';
  assert extensions.pgp_sym_decrypt(decode(v.tax_id_encrypted,'base64'),'test-key-not-secret') = '223456789', 'decrypts';
  assert v.address_state = 'CA' and v.address_zip = '95632-1234' and v.w9_on_file and v.w9_received_at is not null, 'address + w9';
  assert (select tax_id_last4 from public.staff where id='10000000-0000-0000-0000-000000000001') = '6789', 'staff last4';
  assert (select count(*) from public.ssn_access_log where action='tax_info_link_applied' and vendor_id=v.id) = 1, 'logged';
  assert (select cert_text from public.tax_info_submission where vendor_id=v.id) like 'Under penalties%', 'cert stored';
  raise notice 'PASS 6 first tax ID held, office applies it: vendor and staff, encrypted, logged';
end $$;
-- 6b. Same tax ID again (new address) applies with no review.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
insert into tok select 'ana2', public.tax_info_request_create('20000000-0000-0000-0000-000000000001', false)->>'token';
set role service_role;
do $$ declare j jsonb; begin
  j := public.tax_info_portal_submit(pg_temp.form('ana2','{"street":"10 Oak St"}'));
  assert j->>'outcome' = 'applied', 'matching tax ID applies: ' || j::text;
end $$;
reset role;
do $$ begin
  assert (select address_street from public.vendor where id='20000000-0000-0000-0000-000000000001') = '10 Oak St', 'address updated';
  raise notice 'PASS 6b matching tax ID applies directly';
end $$;

-- 7. Conflict with the tax ID on file -> held, vendor untouched; wrong names close the link.
set role service_role;
do $$ declare j jsonb; i int; begin
  for i in 1..4 loop
    j := public.tax_info_portal_check_name(pg_temp.h('ben'), 'Smith');
    assert j->>'error' = 'name_mismatch' and (j->>'tries_left')::int = 5 - i, 'tries ' || j::text;
  end loop;
  j := public.tax_info_portal_submit(pg_temp.form('ben','{"last_name":"Stone","legal_name":"Ben Stone","signature_name":"Ben Stone","tin":"123456781"}'));
  assert j->>'outcome' = 'needs_review', 'ben held: ' || j::text;
end $$;
reset role;
do $$ begin
  assert (select tax_id_last4 from public.vendor where id='20000000-0000-0000-0000-000000000002') = '6780', 'held did not overwrite';
  assert (select count(*) from public.ssn_access_log where action='tax_info_link_held') = 2, 'held logged';
  raise notice 'PASS 7 conflict held, nothing overwritten';
end $$;

-- 8. Review: needs SSN seat + PIN; reject needs a note; apply writes.
set role authenticated;
do $$ declare s uuid; j jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000000b');  -- finance, no SSN seat
  select submission_id into s from public.tax_info_review_list();
  assert s is not null, 'review row';
  begin perform public.tax_info_review_decide(s, true, '246810'); assert false, 'no-ssn seat applied';
  exception when insufficient_privilege then null; end;
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
  assert public.tax_info_review_decide(s, true, '000000')->>'error' = 'INVALID_PIN', 'wrong pin';
  assert public.tax_info_review_decide(s, false, '246810', '')->>'error' = 'note_required', 'note';
  j := public.tax_info_review_decide(s, true, '246810');
  assert j->>'decision' = 'applied', 'decide ' || j::text;
  assert public.tax_info_review_decide(s, true, '246810')->>'error' = 'not_waiting', 'twice';
  raise notice 'PASS 8 review gate';
end $$;
reset role;
do $$ begin
  assert (select tax_id_last4 from public.vendor where id='20000000-0000-0000-0000-000000000002') = '6781', 'review applied';
  raise notice 'PASS 9 review applied';
end $$;

-- 9b. Wrong identity on a first-time record, a staff-row tax ID, and a stale review.
insert into public.staff (id, first_name, last_name, tax_id_last4) values
  ('10000000-0000-0000-0000-000000000003', 'Cy', 'Reyes', null),
  ('10000000-0000-0000-0000-000000000004', 'Di', 'Moss', '1111');
insert into public.vendor (id, name, staff_id) values
  ('20000000-0000-0000-0000-000000000004', 'Cy Reyes', '10000000-0000-0000-0000-000000000003'),
  ('20000000-0000-0000-0000-000000000005', 'Di Moss', '10000000-0000-0000-0000-000000000004');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
insert into tok select 'cy', public.tax_info_request_create('20000000-0000-0000-0000-000000000004', false)->>'token';
insert into tok select 'di', public.tax_info_request_create('20000000-0000-0000-0000-000000000005', false)->>'token';
set role service_role;
do $$ declare j jsonb; begin
  j := public.tax_info_portal_submit(pg_temp.form('cy','{"last_name":"Reyes","legal_name":"Evil Person","signature_name":"Evil Person"}'));
  assert j->>'outcome' = 'needs_review', 'other identity held: ' || j::text;
  j := public.tax_info_portal_submit(pg_temp.form('di','{"last_name":"Moss","legal_name":"Di Moss","signature_name":"Di Moss","tin":"223454444"}'));
  assert j->>'outcome' = 'needs_review', 'staff last4 conflict held: ' || j::text;
end $$;
reset role;
do $$ begin
  assert (select legal_name is null and tax_id_last4 is null from public.vendor where id='20000000-0000-0000-0000-000000000004'), 'cy untouched';
  assert (select tax_id_last4 from public.staff where id='10000000-0000-0000-0000-000000000004') = '1111', 'di staff untouched';
  -- the office changes Di's vendor after she sent it
  update public.vendor set legal_name = 'Diane Moss' where id = '20000000-0000-0000-0000-000000000005';
end $$;
set role authenticated;
do $$ declare s uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
  select submission_id into s from public.tax_info_review_list() where vendor_id = '20000000-0000-0000-0000-000000000005';
  assert public.tax_info_review_decide(s, true, '246810')->>'error' = 'changed_since', 'stale review refused';
  assert (select link_made_by from public.tax_info_review_list() where vendor_id = '20000000-0000-0000-0000-000000000005') = 'fin2@x.test', 'made by';
  raise notice 'PASS 9b wrong identity, staff tax ID and stale review are held';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.ssn_access_log where action='tax_info_link_created') = 6, 'creates logged';
  assert (select count(*) from public.ssn_access_log where action='tax_info_link_applied' and user_email = 'fin@x.test' and ip_address is null) = 2, 'office apply logs real login, no ip';
end $$;

-- 10. Five wrong last names close the link.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
insert into tok select 'oak', public.tax_info_request_create('20000000-0000-0000-0000-000000000003', false)->>'token';
set role service_role;
do $$ declare j jsonb; i int; begin
  assert (public.tax_info_portal_check_name(pg_temp.h('oak'), 'Rentals')->>'is_business')::boolean, 'vendor-only is business';
  assert public.tax_info_portal_check_name(pg_temp.h('oak'), 'LLC')->>'error' = 'name_mismatch', 'LLC refused';
  for i in 1..4 loop j := public.tax_info_portal_check_name(pg_temp.h('oak'), 'Maple'); end loop;
  assert j->>'error' = 'link_closed', 'closed ' || j::text;
  assert public.tax_info_portal_open(pg_temp.h('oak'))->>'state' = 'closed', 'state closed';
  assert public.tax_info_portal_check_name(pg_temp.h('oak'), 'Rentals')->>'error' = 'link_not_open', 'right name after close';
  assert (select count(*) from public.ssn_access_log where action = 'tax_info_link_closed') = 1, 'close logged';
  raise notice 'PASS 10 five wrong names close the link';
end $$;
reset role;
\echo ALL PASS
