-- Run after the rollback file: the pre-change behaviour is back, exactly (including the hole - that is the point of a rollback).
\set N '00000000-0000-0000-0000-00000000000a'
set role authenticated; select set_config('request.jwt.claim.sub', :'N', false), set_config('request.jwt.claim.role', 'authenticated', false) \gset
do $$ declare r record; begin for r in select * from public.probe where scope <> 'impl' loop
  perform public.chk('after rollback, no-seat login: ' || r.name, public._try(r.q), 'ok'); end loop; end $$;
reset role;
set role anon; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false) \gset
do $$ declare r record; begin for r in select * from public.probe where scope <> 'impl' loop
  perform public.chk('after rollback, anon still closed: ' || r.name, public._try(r.q), '42501 permission denied%'); end loop; end $$;
reset role;
select public.chk('no __impl left', (select count(*)::text from pg_proc where proname like '%\_\_impl' escape '\'), '0');
select public.chk('gate helper removed', (select count(*)::text from pg_proc where proname = 'money_rpc_caller_ok'), '0');
do $$ declare r record; begin
  for r in select * from public.before_md5 where proname in ('edit_payment_amount','unreconcile_deposit','reconcile_deposit_to_payment','reconcile_deposit_to_payments','match_mastercare_remittance','run_collections_automation','claim_invoice_number') loop
    perform public.chk('original body restored: ' || r.sig,
      case when exists (select 1 from pg_proc p where p.oid::regprocedure::text = r.sig and md5(p.prosrc) = r.md5) then 'same' else 'DIFFERENT' end, 'same');
  end loop; end $$;
