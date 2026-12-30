-- Behaviour proof for 20261231131500_my_profile_contact_tax.sql.
-- Throwaway cluster only (scripts/verify-my-profile-sql.sh). Every check is an
-- assert; the first failure stops the run.
\set ON_ERROR_STOP 1
insert into public.user_profile (id, email, first_name, last_name, is_active, acct) values
  ('00000000-0000-0000-0000-0000000000a1', 'Ann@X.test', 'Ann', 'Lee', true, false),   -- staff + payee, same email
  ('00000000-0000-0000-0000-0000000000a2', 'dup@x.test', 'Dee', 'Dup', true, false),   -- two staff share the email
  ('00000000-0000-0000-0000-0000000000a3', 'pat@x.test', 'Pat', 'Payee', true, false), -- payee only (office worker)
  ('00000000-0000-0000-0000-0000000000a4', 'gone@x.test', 'Gone', 'Person', false, false), -- inactive login
  ('00000000-0000-0000-0000-0000000000ad', 'boss@x.test', 'Bo', 'Admin', true, true),  -- account administrator
  ('00000000-0000-0000-0000-0000000000ae', 'boss2@x.test', 'Al', 'Admin', true, true);
insert into public.staff (id, first_name, last_name, contact_email, contact_phone, status) values
  ('30000000-0000-0000-0000-000000000001', 'Ann', 'Lee', 'ann@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000002', 'Dee', 'One', 'dup@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000003', 'Dee', 'Two', 'dup@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000006', 'Old', 'Ann', 'taken@x.test', null, 'active'),
  ('30000000-0000-0000-0000-000000000007', 'Quit', 'Ter', 'quit@x.test', null, 'inactive');
insert into public.vendor (id, name, staff_id, address_street, contact_email) values
  ('40000000-0000-0000-0000-000000000001', 'Ann Lee', '30000000-0000-0000-0000-000000000001', null, null),
  ('40000000-0000-0000-0000-000000000003', 'Pat Payee', null, null, 'pat@x.test'),
  ('40000000-0000-0000-0000-000000000006', 'Old Ann', '30000000-0000-0000-0000-000000000006', '9 Elm St', null),
  ('40000000-0000-0000-0000-000000000007', 'Quit Ter', '30000000-0000-0000-0000-000000000007', null, null);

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
  assert not has_function_privilege('anon','public.my_profile_get(boolean)','execute'), 'anon get';
  assert not has_function_privilege('anon','public.my_profile_save_contact(text,text,text,text,text,text)','execute'), 'anon save';
  assert not has_function_privilege('anon','public.my_profile_open_w9_form()','execute'), 'anon w9';
  assert not has_function_privilege('anon','public.my_profile_link_set(uuid,uuid,uuid)','execute'), 'anon link set';
  assert not has_function_privilege('anon','public.my_profile_link_admin_list()','execute'), 'anon link list';
  assert has_function_privilege('authenticated','public.my_profile_get(boolean)','execute'), 'auth get';
  assert not has_function_privilege('authenticated','public.my_profile__me()','execute'), 'auth me';
  assert not has_function_privilege('authenticated','public.my_profile__suggest(uuid)','execute'), 'auth suggest';
  assert not has_function_privilege('authenticated','public.my_profile__log(uuid,uuid,text,text[],uuid)','execute'), 'auth log';
  raise notice 'PASS 1 grants and RLS';
end $$;

set role authenticated;

-- 2. Nobody is linked by email: a matching email alone gives nothing.
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1'); r := public.my_profile_get();
  assert r->>'linked' = 'false', 'linked by email match';
  r := public.my_profile_save_contact(p_phone => '9165550199'); assert r->>'error' = 'not_linked', 'save while unlinked';
  r := public.my_profile_open_w9_form(); assert r->>'error' = 'not_linked', 'w9 while unlinked';
  perform pg_temp.as_user(null);
  begin perform public.my_profile_get(); assert false, 'signed out not refused';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS 2 no automatic link';
end $$;

-- 3. Office linking: only account administrators; suggestions are exact and unique only; never own login.
do $$ declare r jsonb; s jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  begin perform public.my_profile_link_admin_list(); assert false, 'non-admin list';
  exception when insufficient_privilege then null; end;
  begin perform public.my_profile_link_set('00000000-0000-0000-0000-0000000000a1','40000000-0000-0000-0000-000000000006'); assert false, 'self-serve link';
  exception when insufficient_privilege then null; end;

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000ad');
  r := public.my_profile_link_admin_list();
  select x->'suggestion' into s from jsonb_array_elements(r->'logins') x where x->>'user_id' = '00000000-0000-0000-0000-0000000000a1';
  assert s->>'vendor_id' = '40000000-0000-0000-0000-000000000001' and s->>'staff_id' = '30000000-0000-0000-0000-000000000001', 'ann suggestion ' || coalesce(s::text,'null');
  select x->'suggestion' into s from jsonb_array_elements(r->'logins') x where x->>'user_id' = '00000000-0000-0000-0000-0000000000a2';
  assert s is null or s = 'null'::jsonb, 'dup email suggested';
  select x->'suggestion' into s from jsonb_array_elements(r->'logins') x where x->>'user_id' = '00000000-0000-0000-0000-0000000000a3';
  assert s->>'vendor_id' = '40000000-0000-0000-0000-000000000003' and s->>'staff_id' is null, 'payee-only suggestion';
  assert not exists (select 1 from jsonb_array_elements(r->'logins') x where x->>'user_id' = '00000000-0000-0000-0000-0000000000a4'), 'inactive login listed';
  assert jsonb_array_length(r->'payees') = 4, 'payee count';

  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000ad','40000000-0000-0000-0000-000000000003');
  assert r->>'error' = 'own_login', 'own login';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a4','40000000-0000-0000-0000-000000000003');
  assert r->>'error' = 'login_inactive', 'inactive login';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a1','40000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000006');
  assert r->>'error' = 'staff_mismatch', 'staff mismatch';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a3','40000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000006');
  assert r->>'error' = 'staff_mismatch', 'staff paired with a payee that has none';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a2','40000000-0000-0000-0000-000000000007');
  assert r->>'error' = 'staff_inactive', 'inactive staff';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a1','40000000-0000-0000-0000-000000000001');
  assert r->>'ok' = 'true' and r->>'pending' = 'true', 'request ann ' || r::text;
  r := public.my_profile_link_approve('00000000-0000-0000-0000-0000000000a1');
  assert r->>'error' = 'needs_second_admin', 'self-approved ' || r::text;
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a3','40000000-0000-0000-0000-000000000003');
  assert r->>'ok' = 'true', 'request pat';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a2','40000000-0000-0000-0000-000000000006');
  assert r->>'ok' = 'true', 'request dee (to decline)';
end $$;
-- Still nothing linked: a request alone gives no access.
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1'); r := public.my_profile_get();
  assert r->>'linked' = 'false', 'linked before approval';
  -- the second administrator approves two and declines one
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000ae');
  r := public.my_profile_link_approve('00000000-0000-0000-0000-0000000000a1'); assert r->>'ok' = 'true', 'approve ann ' || r::text;
  r := public.my_profile_link_approve('00000000-0000-0000-0000-0000000000a3'); assert r->>'ok' = 'true', 'approve pat';
  r := public.my_profile_link_approve('00000000-0000-0000-0000-0000000000a2', false); assert r->>'declined' = 'true', 'decline';
  r := public.my_profile_link_approve('00000000-0000-0000-0000-0000000000a2'); assert r->>'error' = 'nothing_pending', 'declined still pending';
  r := public.my_profile_link_set('00000000-0000-0000-0000-0000000000a2','40000000-0000-0000-0000-000000000001');
  assert r->>'error' = 'already_linked', 'payee linked twice';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  begin perform public.my_profile_link_approve('00000000-0000-0000-0000-0000000000a2'); assert false, 'non-admin approve';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS 3 office linking needs two administrators';
end $$;
reset role;
do $$ begin
  assert (select staff_id from public.my_profile_link where user_id='00000000-0000-0000-0000-0000000000a1') = '30000000-0000-0000-0000-000000000001', 'staff taken from payee';
  assert (select linked_by from public.my_profile_link where user_id='00000000-0000-0000-0000-0000000000a1') = '00000000-0000-0000-0000-0000000000ae', 'linked_by = approver';
  assert (select count(*) from public.my_profile_event where action='link_set') = 2, 'link log';
  assert (select count(*) from public.my_profile_event where action='link_request') = 3, 'request log';
  assert (select count(*) from public.my_profile_event where action='link_decline') = 1, 'decline log';
  assert (select count(*) from public.my_profile_link_pending) = 0, 'pending left';
  raise notice 'PASS 3b links stored and logged';
end $$;

-- 4. Reading and saving my own record.
set role authenticated;
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1'); r := public.my_profile_get();
  assert r->>'linked' = 'true' and r->>'name' = 'Ann Lee', 'ann get ' || r::text;
  assert r->'missing' ?& array['phone','address','tax_id','legal_name','w9'], 'missing list: ' || (r->'missing')::text;
  assert not (r->'missing' ? 'email'), 'email wrongly missing';
  assert r::text not like '%Old Ann%' and r::text not like '%9 Elm%', 'leaked another person';
  r := public.my_profile_save_contact(p_phone => '555');                 assert r->>'error' = 'phone_invalid', 'phone';
  r := public.my_profile_save_contact(p_email => 'not-an-email');        assert r->>'error' = 'email_invalid', 'email';
  r := public.my_profile_save_contact(p_email => 'TAKEN@x.test');        assert r->>'error' = 'email_in_use', 'email in use';
  r := public.my_profile_save_contact(p_email => 'boss@x.test');         assert r->>'error' = 'email_in_use', 'another login email';
  r := public.my_profile_save_contact(p_email => 'pat@x.test');          assert r->>'error' = 'email_in_use', 'another payee email';
  r := public.my_profile_save_contact(p_street => '1 A St', p_city => 'Sac', p_state => 'California', p_zip => '95814');
  assert r->>'error' = 'state_invalid', 'state';
  r := public.my_profile_save_contact(p_street => '1 A St', p_city => 'Sac', p_state => 'CA', p_zip => '958');
  assert r->>'error' = 'zip_invalid', 'zip';
  r := public.my_profile_save_contact(p_phone => '+1 (916) 555-0199', p_street => ' 12 Oak Ave ', p_city => 'Sacramento',
                                      p_state => 'ca', p_zip => '958141234');
  assert r->>'ok' = 'true', 'save failed: ' || r::text;
  r := public.my_profile_save_contact(p_email => 'ann.new@x.test'); assert r->>'ok' = 'true', 'email save';
  r := public.my_profile_get();
  assert r->>'phone' = '(916) 555-0199' and r->>'email' = 'ann.new@x.test', 'contact ' || r::text;
  assert r->'address'->>'street' = '12 Oak Ave' and r->'address'->>'zip' = '95814-1234' and r->'address'->>'state' = 'CA', 'addr';

  -- payee-only person: contact goes on the payee record
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3'); r := public.my_profile_get();
  assert r->>'linked' = 'true' and r->>'name' = 'Pat Payee' and r->>'email' = 'pat@x.test', 'pat get ' || r::text;
  r := public.my_profile_save_contact(p_phone => '9165550123'); assert r->>'ok' = 'true', 'pat save';
  raise notice 'PASS 4 read and save own record';
end $$;
reset role;
do $$ begin
  assert (select address_street from public.vendor where id='40000000-0000-0000-0000-000000000006') = '9 Elm St', 'other payee changed';
  assert (select contact_email from public.staff where id='30000000-0000-0000-0000-000000000006') = 'taken@x.test', 'other staff changed';
  assert (select contact_phone from public.staff where id='30000000-0000-0000-0000-000000000001') = '(916) 555-0199', 'staff phone';
  assert (select contact_email from public.vendor where id='40000000-0000-0000-0000-000000000001') = 'ann.new@x.test', 'payee email';
  assert (select contact_phone from public.vendor where id='40000000-0000-0000-0000-000000000003') = '(916) 555-0123', 'pat payee phone';
  assert (select count(*) from public.my_profile_event where user_id='00000000-0000-0000-0000-0000000000a1' and action='save_contact') = 2, 'save log count';
  assert (select count(*) from public.system_alert where alert_type='my_profile_address_changed' and resolved_at is null) = 1, 'one address alert';
  assert (select assigned_role from public.system_alert where alert_type='my_profile_address_changed') = 'accounting_manager', 'alert role';
  assert (select description from public.system_alert where alert_type='my_profile_address_changed') not like '%Oak%'
     and (select description || title from public.system_alert where alert_type='my_profile_address_changed') !~ '[0-9]{5}', 'alert leaks address';
  raise notice 'PASS 4b nobody else touched, saves logged';
end $$;

-- 5. W-9 form: own payee only, one open link per payee, logged.
set role authenticated;
do $$ declare r jsonb; r2 jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_open_w9_form(); assert r->>'ok' = 'true' and r->>'path' ~ '^/tax-info/[0-9a-f]{48}$', 'w9 path ' || r::text;
  r2 := public.my_profile_open_w9_form(); assert r2->>'ok' = 'true' and r2->>'path' <> r->>'path', 'second link';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  r := public.my_profile_open_w9_form(); assert r->>'ok' = 'true', 'pat w9';
  raise notice 'PASS 5 w9 form';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.tax_info_request where vendor_id='40000000-0000-0000-0000-000000000001'
          and submitted_at is null and revoked_at is null) = 1, 'one open link';
  assert (select count(*) from public.tax_info_request where vendor_id='40000000-0000-0000-0000-000000000001') = 2, 'two links made';
  assert (select staff_id from public.tax_info_request where vendor_id='40000000-0000-0000-0000-000000000003') is null, 'pat link staff';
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

-- 6b. The reminder's background check (p_log_view false) writes no view row.
reset role;
do $$ declare n int; r jsonb; begin
  n := (select count(*) from public.my_profile_event where action = 'view');
  set local role authenticated;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_get(false);
  reset role;
  assert (select count(*) from public.my_profile_event where action = 'view') = n, 'background check logged a view';
  raise notice 'PASS 6b background check not logged as a view';
end $$;
set role authenticated;

-- 7. Unlinking, a payee turned inactive, and a login turned inactive all end access.
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000ae');
  r := public.my_profile_link_clear('00000000-0000-0000-0000-0000000000a3'); assert r->>'cleared' = 'true', 'clear';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  r := public.my_profile_get(); assert r->>'linked' = 'false', 'still linked after clear';
end $$;
reset role;
-- payee re-pointed to another staff record: link ends
update public.vendor set staff_id = '30000000-0000-0000-0000-000000000006' where id = '40000000-0000-0000-0000-000000000001';
set role authenticated;
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_get(); assert r->>'linked' = 'false', 'stale staff pairing still linked';
end $$;
reset role;
update public.vendor set staff_id = '30000000-0000-0000-0000-000000000001' where id = '40000000-0000-0000-0000-000000000001';
update public.vendor set is_active = false where id = '40000000-0000-0000-0000-000000000001';
set role authenticated;
do $$ declare r jsonb; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  r := public.my_profile_get(); assert r->>'linked' = 'false', 'inactive payee still linked';
  raise notice 'PASS 7 access ends';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.my_profile_event where action='link_clear' and user_id='00000000-0000-0000-0000-0000000000ae') = 1, 'clear logged';
end $$;
do $$ declare r jsonb; begin
  -- name match: payee has no email (like most office payees); a different person with a similar alias must not match
  insert into public.user_profile (id, email, first_name, last_name, is_active, acct)
    values ('00000000-0000-0000-0000-0000000000b1', 'nj@x.test', 'Nina', 'Jay', true, false),
           ('00000000-0000-0000-0000-0000000000b2', 'twin@x.test', 'Sam', 'Twin', true, false);
  insert into public.vendor (id, name, staff_id, address_street, contact_email) values
    ('40000000-0000-0000-0000-0000000000b1', 'Nina  Jay', null, null, null),
    ('40000000-0000-0000-0000-0000000000b9', 'Adi Nina Lou', null, null, null),
    ('40000000-0000-0000-0000-0000000000b2', 'Sam Twin', null, null, null),
    ('40000000-0000-0000-0000-0000000000b3', 'Sam Twin', null, null, null);
  r := public.my_profile__suggest('00000000-0000-0000-0000-0000000000b1');
  assert r->>'vendor_id' = '40000000-0000-0000-0000-0000000000b1' and r->>'why' = 'same name', 'name suggestion: '||coalesce(r::text,'null');
  assert public.my_profile__suggest('00000000-0000-0000-0000-0000000000b2') is null, 'two same-name payees must not be suggested';
  assert not exists (select 1 from public.my_profile_link where user_id = '00000000-0000-0000-0000-0000000000b1'), 'a suggestion never links';
  raise notice 'PASS 8 name suggestion only, never applied';
end $$;
select 'ALL PASS';
