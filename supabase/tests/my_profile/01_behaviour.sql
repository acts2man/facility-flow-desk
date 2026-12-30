-- Behaviour proof for 20261231131500_my_profile_contact_tax.sql.
-- Throwaway cluster only (scripts/verify-my-profile-sql.sh). Every check is an
-- assert; the first failure stops the run.
\set ON_ERROR_STOP 1
insert into public.user_profile (id, email, is_active) values
  ('00000000-0000-0000-0000-0000000000a1', 'Ann@X.test', true),   -- one staff match
  ('00000000-0000-0000-0000-0000000000a2', 'dup@x.test', true),   -- two staff share the email
  ('00000000-0000-0000-0000-0000000000a3', 'none@x.test', true),  -- no staff match
  ('00000000-0000-0000-0000-0000000000a4', 'gone@x.test', false), -- inactive login
  ('00000000-0000-0000-0000-0000000000a5', 'bo@x.test', true);    -- staff with no payee record
insert into public.staff (id, first_name, last_name, contact_email, contact_phone, status) values
  ('30000000-0000-0000-0000-000000000001', 'Ann', 'Lee', 'ann@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000002', 'Dee', 'One', 'dup@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000003', 'Dee', 'Two', 'dup@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000004', 'Gone', 'Person', 'gone@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000005', 'Bo', 'Nopay', 'bo@x.test', '9165550100', 'active'),
  ('30000000-0000-0000-0000-000000000006', 'Old', 'Ann', 'taken@x.test', null, 'active');
insert into public.vendor (id, name, staff_id, address_street) values
  ('40000000-0000-0000-0000-000000000001', 'Ann Lee', '30000000-0000-0000-0000-000000000001', null),
  ('40000000-0000-0000-0000-000000000006', 'Old Ann', '30000000-0000-0000-0000-000000000006', '9 Elm St');

create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(u::text, ''), false) $$;

-- 1. Tables closed, functions callable only by signed-in users, helpers by nobody.
do $$ begin
  assert (select relrowsecurity from pg_class where oid='public.my_profile_link'::regclass), 'rls link';
  assert (select relrowsecurity from pg_class where oid='public.my_profile_event'::regclass), 'rls event';
  assert not has_table_privilege('authenticated','public.my_profile_link','select'), 'auth select link';
  assert not has_table_privilege('authenticated','public.my_profile_link','insert'), 'auth insert link';
  assert not has_table_privilege('authenticated','public.my_profile_event','select'), 'auth select event';
  assert not has_table_privilege('anon','public.my_profile_event','insert'), 'anon insert event';
  assert not has_function_privilege('anon','public.my_profile_get()','execute'), 'anon get';
  assert not has_function_privilege('anon','public.my_profile_save_contact(text,text,text,text,text,text)','execute'), 'anon save';
  assert not has_function_privilege('anon','public.my_profile_open_w9_form()','execute'), 'anon w9';
  assert has_function_privilege('authenticated','public.my_profile_get()','execute'), 'auth get';
  assert not has_function_privilege('authenticated','public.my_profile__staff_id()','execute'), 'auth staff_id';
  assert not has_function_privilege('authenticated','public.my_profile__vendor_id(uuid)','execute'), 'auth vendor_id';
  assert not has_function_privilege('authenticated','public.my_profile__log(uuid,text,text[])','execute'), 'auth log';
  raise notice 'PASS 1 grants and RLS';
end $$;

set role authenticated;

-- 2. Who is "me": one exact email match only; inactive login and no/duplicate match get nothing.
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2'); r := public.my_profile_get();
  assert r->>'linked' = 'false', 'dup email linked';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3'); r := public.my_profile_get();
  assert r->>'linked' = 'false', 'no match linked';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4'); r := public.my_profile_get();
  assert r->>'linked' = 'false', 'inactive login linked';
  perform pg_temp.as_user(null);
  begin perform public.my_profile_get(); assert false, 'signed out not refused';
  exception when insufficient_privilege then null; end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1'); r := public.my_profile_get();
  assert r->>'linked' = 'true' and r->>'first_name' = 'Ann', 'ann not linked (case-insensitive email)';
  assert r->'missing' ?& array['phone','address','tax_id','legal_name','w9'], 'missing list: ' || (r->'missing')::text;
  assert not (r->'missing' ? 'email'), 'email wrongly missing';
  assert r->'tax'->>'last4' is null, 'last4 should be null';
  assert r::text not like '%Old Ann%' and r::text not like '%9 Elm%', 'leaked another person';
  raise notice 'PASS 2 link rules';
end $$;

-- 3. Saving: validation, someone else''s email refused, address goes on own payee only.
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_save_contact(p_phone => '555');                 assert r->>'error' = 'phone_invalid', 'phone';
  r := public.my_profile_save_contact(p_email => 'not-an-email');        assert r->>'error' = 'email_invalid', 'email';
  r := public.my_profile_save_contact(p_email => 'TAKEN@x.test');        assert r->>'error' = 'email_in_use', 'email in use';
  r := public.my_profile_save_contact(p_street => '1 A St', p_city => 'Sac', p_state => 'California', p_zip => '95814');
  assert r->>'error' = 'state_invalid', 'state';
  r := public.my_profile_save_contact(p_street => '1 A St', p_city => 'Sac', p_state => 'CA', p_zip => '958');
  assert r->>'error' = 'zip_invalid', 'zip';
  r := public.my_profile_save_contact(p_phone => '+1 (916) 555-0199', p_street => ' 12 Oak Ave ', p_city => 'Sacramento',
                                      p_state => 'ca', p_zip => '958141234');
  assert r->>'ok' = 'true', 'save failed: ' || r::text;
  r := public.my_profile_get();
  assert r->>'phone' = '(916) 555-0199', 'phone format ' || (r->>'phone');
  assert r->'address'->>'street' = '12 Oak Ave' and r->'address'->>'zip' = '95814-1234' and r->'address'->>'state' = 'CA', 'addr';
  assert not (r->'missing' ? 'phone') and not (r->'missing' ? 'address'), 'still missing ' || (r->'missing')::text;
  raise notice 'PASS 3 save contact';
end $$;
reset role;
do $$ begin
  assert (select address_street from public.vendor where id='40000000-0000-0000-0000-000000000006') = '9 Elm St', 'other payee changed';
  assert (select contact_email from public.staff where id='30000000-0000-0000-0000-000000000006') = 'taken@x.test', 'other staff changed';
  assert (select count(*) from public.my_profile_event where user_id='00000000-0000-0000-0000-0000000000a1' and action='save_contact') = 1, 'save log count';
  assert (select fields from public.my_profile_event where action='save_contact') = array['phone','address'], 'logged fields';
  raise notice 'PASS 3b nobody else touched, save logged';
end $$;

-- 4. The link stays with the staff row even after the contact email changes; nobody else can take it.
set role authenticated;
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_save_contact(p_email => 'ann.new@x.test'); assert r->>'ok' = 'true', 'email save';
  r := public.my_profile_get(); assert r->>'linked' = 'true' and r->>'email' = 'ann.new@x.test', 'link lost after email change';
  raise notice 'PASS 4 link is stable';
end $$;

-- 5. W-9 form: own payee only, no payee = told so, one open link per payee, logged.
do $$ declare r jsonb; r2 jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a5');
  r := public.my_profile_open_w9_form(); assert r->>'error' = 'no_payee_record', 'bo no payee';
  r := public.my_profile_get(); assert r->>'has_payee' = 'false' and not (r->'missing' ? 'tax_id'), 'bo payee flags';
  r := public.my_profile_save_contact(p_street => '1 A St', p_city => 'Sac', p_state => 'CA', p_zip => '95814');
  assert r->>'error' = 'no_payee_record', 'bo address without payee';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_open_w9_form(); assert r->>'ok' = 'true' and r->>'path' ~ '^/tax-info/[0-9a-f]{48}$', 'w9 path ' || r::text;
  r2 := public.my_profile_open_w9_form(); assert r2->>'ok' = 'true' and r2->>'path' <> r->>'path', 'second link';
  raise notice 'PASS 5 w9 form';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.tax_info_request where vendor_id='40000000-0000-0000-0000-000000000001'
          and submitted_at is null and revoked_at is null) = 1, 'one open link';
  assert (select count(*) from public.tax_info_request where vendor_id='40000000-0000-0000-0000-000000000001') = 2, 'two links made';
  assert (select max(expires_at) from public.tax_info_request) < now() + interval '25 hours', 'expiry 1 day';
  assert (select count(*) from public.ssn_access_log where action='tax_info_link_created'
          and vendor_id='40000000-0000-0000-0000-000000000001') = 2, 'office log';
  raise notice 'PASS 5b one open link, logged';
end $$;

-- 6. Waiting for the office: no new form, and tax items are not nagged.
insert into public.tax_info_submission (request_id, vendor_id, staff_id, outcome, review_reason, legal_name,
  tax_classification, tax_id_type, tax_id_encrypted, tax_id_last4, address_street, address_city, address_state,
  address_zip, cert_version, cert_text, signature_name)
select id, vendor_id, staff_id, 'needs_review', 'first tax ID', 'Ann Lee', 'individual', 'ssn', 'x', '1234',
       '12 Oak Ave', 'Sacramento', 'CA', '95814', 'v1', 'cert', 'Ann Lee'
  from public.tax_info_request where vendor_id='40000000-0000-0000-0000-000000000001'
   and submitted_at is null and revoked_at is null;
set role authenticated;
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_get();
  assert r->'tax'->>'waiting_for_office' = 'true', 'waiting flag';
  assert not (r->'missing' ?| array['tax_id','legal_name','w9']), 'tax nagged while waiting ' || (r->'missing')::text;
  r := public.my_profile_open_w9_form(); assert r->>'error' = 'waiting_for_office', 'form while waiting';
  raise notice 'PASS 6 waiting for office';
end $$;
reset role;
select 'ALL PASS';
