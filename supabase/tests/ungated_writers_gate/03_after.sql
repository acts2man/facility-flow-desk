-- AFTER the migration: bodies, grants, and who may do what. Real roles (authenticated / service_role / anon / owner).
\set u_active   '''a0000000-0000-0000-0000-000000000001'''
\set u_inactive '''a0000000-0000-0000-0000-000000000002'''
\set u_overseer '''a0000000-0000-0000-0000-000000000003'''
\set u_writer   '''a0000000-0000-0000-0000-000000000004'''
\set u_unknown  '''a0000000-0000-0000-0000-000000000009'''
\set u_both     '''a0000000-0000-0000-0000-000000000005'''
\set u_cover    '''a0000000-0000-0000-0000-000000000006'''
\set u_cover_old '''a0000000-0000-0000-0000-000000000007'''
\set u_ov_off   '''a0000000-0000-0000-0000-000000000008'''
\set r1 '''c0000000-0000-0000-0000-000000000001'''
insert into public.t_writers values (:u_both);   -- u_both (user_profile + home_overseer role row are made in 02_before): writer AND overseer

select 'bodies: live byte for byte once the guard block is removed' as section;
select public.t_is(public.t_body_md5('sync_resident_billing_flags') = '0c53f0a8f8a4d063cbb9b26d270babaf', 'after: sync body minus guard = live');
select public.t_is(public.t_body_md5('ensure_mc_lt_billing_on_wrap') = '72b52616c814a253ddc4538ba790868b', 'after: ensure_mc_lt body minus guard = live');
select public.t_is(public.t_body_md5('save_insurance_mailing_address') = '890c6f4c633bec586257b23a0bc99416', 'after: save_insurance body minus guard = live');
select public.t_is(public.t_chat_inner_md5() = 'e205e871e7dc78602495bc1143b93995', 'after: chat list select = live (whitespace-collapsed)');
select public.t_is((select string_agg(proname, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace and proname not like 't\_%' and prosrc like '%>>> G access guard%') = 'ensure_mc_lt_billing_on_wrap,list_internal_chat_users,save_insurance_mailing_address,sync_resident_billing_flags', 'after: exactly the four intended functions carry the guard block');
select public.t_is((select bool_and(prosecdef and proconfig = array['search_path=public'] and provolatile = 'v' and pg_get_userbyid(proowner) = 'postgres')
   from pg_proc where pronamespace = 'public'::regnamespace and proname in ('sync_resident_billing_flags','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users')),
   'after: all four still SECURITY DEFINER, search_path=public, volatile, owned by postgres');
select public.t_is((select string_agg(proname || '(' || pg_get_function_identity_arguments(oid) || ')->' || pg_get_function_result(oid), ' | ' order by proname)
   from pg_proc where pronamespace = 'public'::regnamespace and proname in ('sync_resident_billing_flags','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users'))
   = 'ensure_mc_lt_billing_on_wrap(p_resident_id uuid, p_wrap_date date, p_mc_rate numeric)->jsonb | list_internal_chat_users()->jsonb | save_insurance_mailing_address(p_policy_id uuid, p_mailing_address text, p_source text, p_saved_by text)->jsonb | sync_resident_billing_flags(p_resident_id uuid)->integer',
   'after: argument lists and result types unchanged');
select public.t_is((select string_agg(proname || ':' || pronargdefaults, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('sync_resident_billing_flags','ensure_pay_periods','record_email_delivery_event','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users'))
   = 'ensure_mc_lt_billing_on_wrap:0,ensure_pay_periods:1,list_internal_chat_users:0,record_email_delivery_event:7,save_insurance_mailing_address:0,sync_resident_billing_flags:1',
   'after: parameter defaults unchanged (live: sync 1, ensure_pay_periods 1, record_email_delivery_event 7, others 0)');
select public.t_is((select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('sync_resident_billing_flags','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users','ensure_pay_periods','record_email_delivery_event')) = 6,
   'after: still exactly six functions (no overload added)');

select 'grants' as section;
select public.t_is(not has_function_privilege('authenticated', 'public.ensure_pay_periods(integer)', 'execute'), 'authenticated can NOT execute ensure_pay_periods');
select public.t_is(not has_function_privilege('authenticated', 'public.record_email_delivery_event(text,text,text,text,text,text,text,timestamptz,jsonb)', 'execute'), 'authenticated can NOT execute record_email_delivery_event');
select public.t_is(has_function_privilege('service_role', 'public.ensure_pay_periods(integer)', 'execute') and has_function_privilege('service_role', 'public.record_email_delivery_event(text,text,text,text,text,text,text,timestamptz,jsonb)', 'execute'), 'service_role keeps both');
select public.t_is(has_function_privilege('postgres', 'public.ensure_pay_periods(integer)', 'execute'), 'the owner (pg_cron) keeps ensure_pay_periods');
select public.t_is(not has_function_privilege('anon', 'public.ensure_pay_periods(integer)', 'execute') and not has_function_privilege('anon', 'public.record_email_delivery_event(text,text,text,text,text,text,text,timestamptz,jsonb)', 'execute'), 'anon has neither');
select public.t_is((select bool_and(not has_function_privilege('anon', p.oid, 'execute') and has_function_privilege('authenticated', p.oid, 'execute') and has_function_privilege('service_role', p.oid, 'execute'))
   from pg_proc p where pronamespace = 'public'::regnamespace and proname in ('sync_resident_billing_flags','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users')),
   'the four guarded functions: anon no, authenticated yes (the guard decides), service_role yes');
select public.t_is((select bool_and(not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
   from pg_proc p where pronamespace = 'public'::regnamespace and proname in ('sync_resident_billing_flags','ensure_mc_lt_billing_on_wrap','save_insurance_mailing_address','list_internal_chat_users','ensure_pay_periods','record_email_delivery_event')),
   'no function of the six grants EXECUTE to PUBLIC');

select 'signed-in login with no profile (unknown), then a deactivated one' as section;
select set_config('request.jwt.claim.sub', :u_unknown, false);
set role authenticated;
select public.t_expect($$select public.sync_resident_billing_flags('c0000000-0000-0000-0000-000000000001')$$, '42501', 'unknown: sync refused');
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, '42501', 'unknown: sync-all refused');
select public.t_expect($$select public.list_internal_chat_users()$$, '42501', 'unknown: chat list refused');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'x', 'home', 'forged')$$, '42501', 'unknown: save address refused');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 1234.5)$$, '42501', 'unknown: ensure_mc_lt refused');
select public.t_expect($$select public.ensure_pay_periods(1)$$, '42501', 'unknown: ensure_pay_periods refused (no privilege)');
select public.t_expect($$select public.record_email_delivery_event('email.bounced','a@example.test',null,null,'permanent',null,null,null,'{}'::jsonb)$$, '42501', 'unknown: record_email_delivery_event refused (no privilege)');
select set_config('request.jwt.claim.sub', :u_inactive, false);
select public.t_expect($$select public.sync_resident_billing_flags('c0000000-0000-0000-0000-000000000001')$$, '42501', 'deactivated: sync refused');
select public.t_expect($$select public.list_internal_chat_users()$$, '42501', 'deactivated: chat list refused');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'x', 'home', 'forged')$$, '42501', 'deactivated: save address refused');
reset role;
select public.t_is((select count(*) from public.billing_profile) = 0 and (select mailing_address from public.insurance_policy where id = 'd0000000-0000-0000-0000-000000000001') = 'old address', 'refused calls changed nothing');

select 'an ordinary active login' as section;
select set_config('request.jwt.claim.sub', :u_active, false);
set role authenticated;
select public.t_expect($$select public.sync_resident_billing_flags('c0000000-0000-0000-0000-000000000001')$$, 'ok', 'active: sync for one resident still works (BillingProfileSection / IncomeTab)');
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, '42501', 'active non-writer: sync-all refused');
select public.t_expect($$select public.list_internal_chat_users()$$, 'ok', 'active: chat list still works');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'new address', 'home', 'Ann')$$, 'ok', 'active: save address still works (InsuranceTab)');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 1234.5)$$, '42501', 'active non-writer: ensure_mc_lt refused');
select public.t_expect($$select public.sync_resident_billing_flags()$$, '42501', 'active non-writer: sync with NO argument (the declared default) is the all-residents form and is refused');
reset role;
select public.t_is((select mailing_address from public.insurance_policy where id = 'd0000000-0000-0000-0000-000000000001') = 'new address', 'active: the address really changed');
select public.t_is((select count(*) from public.billing_profile) = 0, 'active non-writer: no billing profile was created');
select public.t_is((select jsonb_array_length(public.list_internal_chat_users()->'users')) = 6 and not (public.list_internal_chat_users()::text like '%gone@example.test%'), 'chat list lists the six active logins and not the deactivated one');

select 'an overseer (active): locked out of billing, but keeps the Insurance tab for her own / covered homes' as section;
select set_config('request.jwt.claim.sub', :u_overseer, false);
set role authenticated;
select public.t_expect($$select public.sync_resident_billing_flags('c0000000-0000-0000-0000-000000000001')$$, '42501', 'overseer: sync refused');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'x', 'home', 'o')$$, '42501', 'overseer: save address for a resident in ANOTHER home refused');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 99)$$, '42501', 'overseer: ensure_mc_lt refused');
select public.t_expect($$select public.list_internal_chat_users()$$, 'ok', 'overseer: chat list still works (overseerMaintenanceApi)');
select set_config('request.jwt.claim.sub', :u_both, false);
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 99)$$, '42501', 'a login that is BOTH writer and overseer-locked: ensure_mc_lt refused (fail closed)');
reset role;
select public.t_is((select mailing_address from public.insurance_policy where id = 'd0000000-0000-0000-0000-000000000001') = 'new address' and (select count(*) from public.billing_profile) = 0, 'refused overseer calls changed nothing');

select 'overseers and the Insurance tab (owner decision 2026-12-13): own home or covered home only' as section;
select set_config('request.jwt.claim.sub', :u_overseer, false);
set role authenticated;
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000002', 'own home addr', 'home', 'Olive')$$, 'ok', 'overseer: save for a resident in HER OWN home allowed');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'x', 'home', 'o')$$, '42501', 'overseer: another home refused');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000003', 'x', 'home', 'o')$$, '42501', 'overseer: a resident with no active placement refused');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000004', 'x', 'home', 'o')$$, '42501', 'overseer: a discharged resident refused');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-0000000000ff', 'x', 'home', 'o')$$, '42501', 'overseer: a policy id that does not exist answers the same refusal (no probing)');
select set_config('request.jwt.claim.sub', :u_cover, false);
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000002', 'covered home addr', 'home', 'Cora')$$, 'ok', 'covering overseer: a home she COVERS today allowed');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'x', 'home', 'c')$$, '42501', 'covering overseer: another home refused');
select set_config('request.jwt.claim.sub', :u_cover_old, false);
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000002', 'x', 'home', 'c')$$, '42501', 'overseer whose cover ENDED yesterday: refused');
select set_config('request.jwt.claim.sub', :u_ov_off, false);
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000002', 'x', 'home', 'i')$$, '42501', 'INACTIVE overseer with a home: refused');
select set_config('request.jwt.claim.sub', :u_both, false);
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000002', 'x', 'home', 'b')$$, '42501', 'a billing writer who also holds an overseer role, with no home: refused (fail closed)');
select set_config('request.jwt.claim.sub', :u_unknown, false);
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000002', 'x', 'home', 'u')$$, '42501', 'a login with no user_profile: refused');
reset role;
select public.t_is((select mailing_address from public.insurance_policy where id = 'd0000000-0000-0000-0000-000000000002') = 'covered home addr'
  and (select mailing_address from public.insurance_policy where id in ('d0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000004') limit 1) like 'old address%',
  'only the two allowed saves changed anything (the last allowed value stands, the refused policies are untouched)');
select public.t_is((select count(*) from public.insurance_policy where mailing_address = 'x') = 0, 'no refused call wrote its value');
select set_config('request.jwt.claim.sub', :u_active, false);
set role authenticated;
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'a', 'home', 'Ann')$$, 'ok', 'a non-overseer active login: still allowed for a resident in any home (unchanged)');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000004', 'a', 'home', 'Ann')$$, 'ok', 'a non-overseer active login: still allowed for any policy (unchanged)');
select set_config('request.jwt.claim.sub', :u_writer, false);
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000003', 'w', 'home', 'Wes')$$, 'ok', 'a billing writer: still allowed (unchanged)');
reset role;
select set_config('request.jwt.claim.sub', :u_overseer, false);

select 'a billing writer' as section;
select set_config('request.jwt.claim.sub', :u_writer, false);
set role authenticated;
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, 'ok', 'writer: sync-all allowed');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 1234.5)$$, 'ok', 'writer: ensure_mc_lt allowed (Bed Lease wrap)');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 1234.5)$$, 'ok', 'writer: second call is the idempotent short-circuit, not an error');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 0)$$, 'P0001', 'writer: the body''s own validation still runs (rate must be > 0)');
reset role;
select public.t_is((select count(*) from public.billing_profile where status = 'active' and billing_type = 'long_term' and rate_amount = 1234.5) = 1, 'writer: exactly one MC Long-Term profile at the given rate');

select 'no login (service_role, the owner / pg_cron, a trigger chain): unchanged' as section;
select set_config('request.jwt.claim.sub', '', false);
set role service_role;
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, 'ok', 'service_role: sync-all');
select public.t_expect($$select public.sync_resident_billing_flags('c0000000-0000-0000-0000-000000000001')$$, 'ok', 'service_role: sync one');
select public.t_expect($$select public.list_internal_chat_users()$$, 'ok', 'service_role: chat list');
select public.t_expect($$select public.save_insurance_mailing_address('d0000000-0000-0000-0000-000000000001', 'sr', 'home', 'system')$$, 'ok', 'service_role: save address');
select public.t_expect($$select public.ensure_mc_lt_billing_on_wrap('c0000000-0000-0000-0000-000000000001', current_date, 5)$$, 'ok', 'service_role: ensure_mc_lt');
select public.t_expect($$select public.ensure_pay_periods(1)$$, 'ok', 'service_role: ensure_pay_periods');
select public.t_expect($$select public.record_email_delivery_event('email.bounced','a@example.test',null,null,'permanent',null,null,null,'{}'::jsonb)$$, 'ok', 'service_role: record_email_delivery_event (what resend-inbound does)');
reset role;
select public.t_expect($$select public.ensure_pay_periods(1)$$, 'ok', 'owner: ensure_pay_periods (what the weekly cron job does)');
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, 'ok', 'owner: sync-all');
select 'anon' as section;
set role anon;
select public.t_expect($$select public.list_internal_chat_users()$$, '42501', 'anon: chat list refused (no privilege)');
select public.t_expect($$select public.sync_resident_billing_flags(null)$$, '42501', 'anon: sync refused (no privilege)');
reset role;
