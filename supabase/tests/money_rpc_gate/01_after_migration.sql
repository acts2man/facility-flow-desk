-- Run as the `authenticator` login (so session_user is NOT postgres, as under PostgREST), switching role per probe.
\set N '00000000-0000-0000-0000-00000000000a'
\set F '00000000-0000-0000-0000-00000000000f'
\set W '00000000-0000-0000-0000-000000000011'

-- anon: nothing executes
set role anon; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false) \gset
do $$ declare r record; begin for r in select * from public.probe where scope <> 'impl' loop
  perform public.chk('anon cannot call ' || r.name, public._try(r.q), '42501 permission denied%'); end loop; end $$;
reset role;

-- a signed-in login with no seat: refused by the wrapper (client-called) or by the grant (server-only, impl)
set role authenticated; select set_config('request.jwt.claim.sub', :'N', false), set_config('request.jwt.claim.role', 'authenticated', false) \gset
do $$ declare r record; begin for r in select * from public.probe loop
  perform public.chk('no-seat login: ' || r.name, public._try(r.q),
    case when r.scope in ('money','write') then '42501 not authorized%' else '42501 permission denied%' end); end loop; end $$;
-- the trigger path (definer trigger -> revoked server-only function) still works for that same login
select public.chk('trigger path still runs apply_cash_allocation', public._try('insert into public.pay default values'), 'ok');
select public.chk('trigger body completed', (select count(*)::text from public.pay_alloc_log), '1');
-- an invoker function that calls claim_invoice_number is refused for her, not silently allowed
select public.chk('invoker generate_stub refused for no-seat login', public._try('select public.generate_stub(''LLC-0001'')'), '42501 not authorized%');
reset role;

-- a finance seat: client-called ok, server-only and impl still closed to the client role
set role authenticated; select set_config('request.jwt.claim.sub', :'F', false), set_config('request.jwt.claim.role', 'authenticated', false) \gset
do $$ declare r record; begin for r in select * from public.probe loop
  perform public.chk('finance seat: ' || r.name, public._try(r.q),
    case when r.scope in ('money','write') then 'ok' else '42501 permission denied%' end); end loop; end $$;
select public.chk('invoker generate_stub works for finance seat', public._try('select public.generate_stub(''LLC-0001'')'), 'ok');
-- signatures, argument names and defaults survived
select public.chk('edit_payment_amount reason passes through', (public.edit_payment_amount(gen_random_uuid(), 10, 'why'))->>'reason', 'why');
select public.chk('edit_payment_amount default reason is null', coalesce((public.edit_payment_amount(p_payment_id := gen_random_uuid(), p_new_amount := 10))->>'reason', 'NULL'), 'NULL');
select public.chk('claim short default year', public.claim_invoice_number('LLC-0001'), 'impl-short-LLC-0001-now');
select public.chk('claim short explicit year', public.claim_invoice_number('LLC-0001', 2027), 'impl-short-LLC-0001-2027');
select public.chk('claim long named args', (public.claim_invoice_number(p_facility_id := gen_random_uuid(), p_customer_id := gen_random_uuid(), p_notes := 'n'))->>'notes', 'n');
select public.chk('reconcile_deposit_to_payments default pni array', (public.reconcile_deposit_to_payments(p_deposit_id := gen_random_uuid(), p_payment_ids := array[gen_random_uuid()]))->>'pni', '0');
select public.chk('match_mastercare_remittance columns', (select matched || '/' || review || '/' || unmatched from public.match_mastercare_remittance()), '7/8/9');
reset role;

-- a seat that may write billing data but is not in the money-table gate: invoice numbers yes, payments no
set role authenticated; select set_config('request.jwt.claim.sub', :'W', false), set_config('request.jwt.claim.role', 'authenticated', false) \gset
do $$ declare r record; begin for r in select * from public.probe where scope in ('money','write') loop
  perform public.chk('write-only seat: ' || r.name, public._try(r.q), case when r.scope = 'write' then 'ok' else '42501 not authorized%' end); end loop; end $$;
reset role;

-- a signed-in role token with NO user id must not pass as "the system"
set role authenticated; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'authenticated', false) \gset
do $$ declare r record; begin for r in select * from public.probe where scope in ('money','write') loop
  perform public.chk('authenticated token without a user id: ' || r.name, public._try(r.q), '42501 not authorized%'); end loop; end $$;
reset role;

-- service_role (edge functions): wrappers and server-only functions run, impl stays closed
set role service_role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false) \gset
do $$ declare r record; begin for r in select * from public.probe loop
  perform public.chk('service_role: ' || r.name, public._try(r.q), case when r.scope = 'impl' then '42501 permission denied%' else 'ok' end); end loop; end $$;
reset role;
