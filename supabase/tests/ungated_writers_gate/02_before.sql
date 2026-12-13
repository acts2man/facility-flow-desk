-- BEFORE state = live as read on 2026-12-12 (the rollback file installs live's bodies). Documents the finding with real roles.
\set u_active   '''a0000000-0000-0000-0000-000000000001'''
\set u_inactive '''a0000000-0000-0000-0000-000000000002'''
\set u_overseer '''a0000000-0000-0000-0000-000000000003'''
\set u_writer   '''a0000000-0000-0000-0000-000000000004'''
\set u_unknown  '''a0000000-0000-0000-0000-000000000009'''
insert into public.user_profile (id, email, is_active, first_name, last_name) values
  (:u_active, 'active@example.test', true, 'Ann', 'Active'), (:u_inactive, 'gone@example.test', false, 'Gus', 'Gone'),
  (:u_overseer, 'overseer@example.test', true, 'Olive', 'Overseer'), (:u_writer, 'writer@example.test', true, 'Wes', 'Writer');
-- the overseers: a role row each (the REAL overseer_lock_applies() / overseer__role() read functional_assignment)
\set u_cover    '''a0000000-0000-0000-0000-000000000006'''
\set u_cover_old '''a0000000-0000-0000-0000-000000000007'''
\set u_ov_off   '''a0000000-0000-0000-0000-000000000008'''
\set u_both     '''a0000000-0000-0000-0000-000000000005'''
\set h1 '''f0000000-0000-0000-0000-000000000001'''
\set h2 '''f0000000-0000-0000-0000-000000000002'''
\set h3 '''f0000000-0000-0000-0000-000000000003'''
insert into public.user_profile (id, email, is_active, first_name, last_name) values
  (:u_cover, 'cover@example.test', true, 'Cora', 'Cover'), (:u_cover_old, 'coverold@example.test', true, 'Cass', 'Old'),
  (:u_ov_off, 'ovoff@example.test', false, 'Ivy', 'Inactive'), (:u_both, 'both@example.test', true, 'Bo', 'Both');
insert into public.functional_assignment (user_email, assigned_role) values
  ('overseer@example.test', 'home_overseer'), ('cover@example.test', 'home_overseer'), ('coverold@example.test', 'home_overseer'),
  ('ovoff@example.test', 'home_overseer'), ('both@example.test', 'home_overseer'),
  ('active@example.test', 'caregiver'), ('writer@example.test', 'accounting_manager');
-- homes: h1 = the overseer's own home, h2 = somebody else's, h3 = the covering overseer's own home
insert into public.facility values (:h1, 'main', 'active'), (:h2, 'main', 'active'), (:h3, 'main', 'active');
insert into public.user_facility_access (user_id, user_email, facility_id) values
  (:u_overseer, 'overseer@example.test', :h1), (:u_cover, 'cover@example.test', :h3), (:u_cover_old, 'coverold@example.test', :h3),
  (:u_ov_off, 'ovoff@example.test', :h1);
-- u_cover covers u_overseer today; u_cover_old's cover ended yesterday
insert into public.overseer_cover values
  (:u_cover, :u_overseer, null, public.overseer__today() - 3, public.overseer__today() + 3),
  (:u_cover_old, :u_overseer, null, public.overseer__today() - 9, public.overseer__today() - 1);
-- residents: r1 in h2 (policy d..01), r2 in h1 (policy d..02), r3 active but NOT placed (d..03), r4 discharged in h1 (d..04)
insert into public.room values ('e0000000-0000-0000-0000-000000000001', :h1), ('e0000000-0000-0000-0000-000000000002', :h2);
insert into public.bed values ('b0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001'),
  ('b0000000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000000002'), ('b0000000-0000-0000-0000-000000000003', 'e0000000-0000-0000-0000-000000000001');
insert into public.t_writers values (:u_writer);
insert into public.resident values ('c0000000-0000-0000-0000-000000000001', 'not_started', false);
insert into public.payer_alias (canonical, alias) values ('mastercare_recuperative', 'MC Recup'), ('mastercare_long_term', 'MC LT');
insert into public.resident values ('c0000000-0000-0000-0000-000000000002', 'not_started', false), ('c0000000-0000-0000-0000-000000000003', 'not_started', false);
insert into public.resident values ('c0000000-0000-0000-0000-000000000004', 'not_started', false, 'discharged');
insert into public.assignment (resident_id, bed_id, status) values
  ('c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002', 'active'),
  ('c0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000001', 'active'),
  ('c0000000-0000-0000-0000-000000000004', 'b0000000-0000-0000-0000-000000000003', 'active');
insert into public.insurance_policy (id, resident_id, mailing_address) values
  ('d0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'old address'),
  ('d0000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000002', 'old address 2'),
  ('d0000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000003', 'old address 3'),
  ('d0000000-0000-0000-0000-000000000004', 'c0000000-0000-0000-0000-000000000004', 'old address 4');

select 'the overseer helpers are the live bodies (md5 read from live 2026-12-12)' as section;
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer_can_access_resident') = 'a6f818e2fab76be4f8fd77079b0e9d67', 'fixture: overseer_can_access_resident body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__work_homes') = '5866573c229290bcdd610b5b533eb914', 'fixture: overseer__work_homes body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__my_homes') = '1b7127614471948bfdc5589b9a265a5b', 'fixture: overseer__my_homes body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__cover_homes') = '396e220b58933133a607741a118a0037', 'fixture: overseer__cover_homes body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__own_homes_of') = 'd87e8e127833c193c3c6d4280a2863b3', 'fixture: overseer__own_homes_of body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__role') = 'b3eb3f512729d53731d3e286aed516e3', 'fixture: overseer__role body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__is_overseer') = '4e13bdac34539c9497338d3fd705d8e2', 'fixture: overseer__is_overseer body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'overseer__today') = 'd866c1dc544f025908ac18ff80013193', 'fixture: overseer__today body = live');
select public.t_is((select md5(prosrc) from pg_proc where proname = 'normalize_role') = '0814f50865b7ddc49f75285706001e9c', 'fixture: normalize_role body = live');

select 'live body check (the rollback file reproduces live)' as section;
select public.t_is(public.t_body_md5('sync_resident_billing_flags') = '0c53f0a8f8a4d063cbb9b26d270babaf', 'before: sync body md5 = live');
select public.t_is(public.t_body_md5('ensure_mc_lt_billing_on_wrap') = '72b52616c814a253ddc4538ba790868b', 'before: ensure_mc_lt body md5 = live');
select public.t_is(public.t_body_md5('save_insurance_mailing_address') = '890c6f4c633bec586257b23a0bc99416', 'before: save_insurance body md5 = live (CRLF normalised)');
select public.t_is(public.t_body_md5('list_internal_chat_users') = '4c8ed434d07e905d65e3f23c05c09dd9', 'before: chat list body md5 = live (CRLF normalised)');
select public.t_is(public.t_chat_live_md5() = 'e205e871e7dc78602495bc1143b93995', 'before: chat list whitespace-collapsed md5 = live');

select public.t_is((select string_agg(proname || ':' || pronargdefaults, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('sync_resident_billing_flags','ensure_pay_periods','record_email_delivery_event','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users'))
   = 'ensure_mc_lt_billing_on_wrap:0,ensure_pay_periods:1,list_internal_chat_users:0,record_email_delivery_event:7,save_insurance_mailing_address:0,sync_resident_billing_flags:1',
   'before: parameter defaults unchanged (live: sync 1, ensure_pay_periods 1, record_email_delivery_event 7, others 0)');

select 'the finding: a signed-in login with no standing at all can run each one' as section;
select set_config('request.jwt.claim.sub', :u_unknown, false);
set role authenticated;
select public.t_expect($$select public.sync_resident_billing_flags('c0000000-0000-0000-0000-000000000001')$$, 'ok', 'before: unknown login runs sync for one resident');
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, 'ok', 'before: unknown login runs sync for ALL residents');
select public.t_expect($$select public.list_internal_chat_users()$$, 'ok', 'before: unknown login lists every active login');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'x', 'home', 'forged name')$$, 'ok', 'before: unknown login overwrites a mailing address');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 1234.5)$$, 'ok', 'before: unknown login creates a billing profile');
select public.t_expect($$select public.ensure_pay_periods(1)$$, 'ok', 'before: unknown login runs ensure_pay_periods');
select public.t_expect($$select public.record_email_delivery_event('email.bounced','a@example.test',null,null,'permanent',null,null,null,'{}'::jsonb)$$, 'ok', 'before: unknown login records an e-mail delivery event');
reset role;
select public.t_is((select count(*) from public.billing_profile where status = 'active' and billing_type = 'long_term') = 1, 'before: that billing profile now exists');
delete from public.billing_profile; update public.insurance_policy set mailing_address = 'old address';
select public.t_is(has_function_privilege('authenticated', 'public.ensure_pay_periods(integer)', 'execute'), 'before: authenticated may execute ensure_pay_periods');
select public.t_is(has_function_privilege('authenticated', 'public.record_email_delivery_event(text,text,text,text,text,text,text,timestamptz,jsonb)', 'execute'), 'before: authenticated may execute record_email_delivery_event');
