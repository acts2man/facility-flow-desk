-- BEFORE state = live as read on 2026-12-12 (the rollback file installs live's bodies). Documents the finding with real roles.
\set u_active   '''a0000000-0000-0000-0000-000000000001'''
\set u_inactive '''a0000000-0000-0000-0000-000000000002'''
\set u_overseer '''a0000000-0000-0000-0000-000000000003'''
\set u_writer   '''a0000000-0000-0000-0000-000000000004'''
\set u_unknown  '''a0000000-0000-0000-0000-000000000009'''
insert into public.user_profile (id, email, is_active, first_name, last_name) values
  (:u_active, 'active@example.test', true, 'Ann', 'Active'), (:u_inactive, 'gone@example.test', false, 'Gus', 'Gone'),
  (:u_overseer, 'overseer@example.test', true, 'Olive', 'Overseer'), (:u_writer, 'writer@example.test', true, 'Wes', 'Writer');
insert into public.t_overseers values (:u_overseer);
insert into public.t_writers values (:u_writer);
insert into public.resident values ('c0000000-0000-0000-0000-000000000001', 'not_started', false);
insert into public.payer_alias (canonical, alias) values ('mastercare_recuperative', 'MC Recup'), ('mastercare_long_term', 'MC LT');
insert into public.insurance_policy (id, mailing_address) values ('d0000000-0000-0000-0000-000000000001', 'old address');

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
