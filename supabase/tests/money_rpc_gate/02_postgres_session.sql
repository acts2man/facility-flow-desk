-- Run as postgres: what pg_cron and the SQL editor see. No signed-in user, session_user = postgres.
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false) \gset
do $$ declare r record; begin for r in select * from public.probe loop
  perform public.chk('postgres session (cron): ' || r.name, public._try(r.q), 'ok'); end loop; end $$;

-- the renamed originals are byte-identical to what was there before (rename keeps the body)
do $$ declare r record; v text; begin
  for r in select * from public.before_md5 where proname in ('edit_payment_amount','unreconcile_deposit','reconcile_deposit_to_payment','reconcile_deposit_to_payments','match_mastercare_remittance','run_collections_automation','claim_invoice_number') loop
    select string_agg(md5(prosrc), ',') into v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = r.proname || '__impl';
    perform public.chk('body preserved: ' || r.sig, case when v like '%' || r.md5 || '%' then 'same' else 'DIFFERENT' end, 'same');
  end loop; end $$;
select public.chk('exactly 8 __impl functions', (select count(*)::text from pg_proc where proname like '%\_\_impl' escape '\'), '8');
select public.chk('no anon/authenticated/service_role privilege on any __impl',
  (select count(*)::text from pg_proc p where proname like '%\_\_impl' escape '\' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))), '0');
select public.chk('gate helper not callable by any client role',
  (select count(*)::text from pg_proc p where proname = 'money_rpc_caller_ok' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), '0');
