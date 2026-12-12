-- Throwaway-cluster fixture: stand-ins for the 18 live functions (same signatures, same ACL as read from live 2026-12-12),
-- the two gate functions, auth.uid()/auth.role(), and the callers that must keep working (a definer trigger and an invoker
-- function). The stub bodies return a marker so the proof can tell "the original ran" from "the wrapper refused".
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create role authenticator login noinherit;
grant anon, authenticated, service_role to authenticator;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create table public.seat (uid uuid primary key, money boolean not null, wr boolean not null);
create function public.can_use_billing_money_tables() returns boolean language sql stable security definer set search_path = public
  as $$ select coalesce((select money from seat where uid = auth.uid()), false) $$;
create function public.can_write_billing_data() returns boolean language sql stable security definer set search_path = public
  as $$ select coalesce((select wr from seat where uid = auth.uid()), false) $$;
grant execute on function public.can_use_billing_money_tables(), public.can_write_billing_data() to authenticated, service_role;
insert into public.seat values
  ('00000000-0000-0000-0000-00000000000f', true,  true),   -- finance seat
  ('00000000-0000-0000-0000-000000000011', false, true),   -- may write billing data, not the money tables
  ('00000000-0000-0000-0000-00000000000a', false, false);  -- any other signed-in login (caregiver, overseer, ...)

-- The 8 client-called stubs.
create function public.edit_payment_amount(p_payment_id uuid, p_new_amount numeric, p_reason text default null) returns jsonb
  language plpgsql security definer set search_path = public as $$ begin return jsonb_build_object('impl','edit_payment_amount','reason',p_reason); end $$;
create function public.unreconcile_deposit(p_deposit_id uuid) returns jsonb
  language plpgsql security definer as $$ begin return jsonb_build_object('impl','unreconcile_deposit'); end $$;
create function public.reconcile_deposit_to_payment(p_deposit_id uuid, p_payment_id uuid) returns jsonb
  language plpgsql security definer as $$ begin return jsonb_build_object('impl','reconcile_deposit_to_payment'); end $$;
create function public.reconcile_deposit_to_payments(p_deposit_id uuid, p_payment_ids uuid[], p_pni_transaction_ids uuid[] default '{}'::uuid[]) returns jsonb
  language plpgsql security definer as $$ begin return jsonb_build_object('impl','reconcile_deposit_to_payments','pni',coalesce(array_length(p_pni_transaction_ids,1),0)); end $$;
create function public.match_mastercare_remittance() returns table(matched integer, review integer, unmatched integer)
  language plpgsql security definer as $$ begin return query select 7, 8, 9; end $$;
create function public.run_collections_automation() returns jsonb
  language plpgsql security definer set search_path = public as $$ begin return jsonb_build_object('impl','run_collections_automation'); end $$;
create function public.claim_invoice_number(p_llc_id text, p_year integer default null) returns text
  language plpgsql security definer set search_path = public as $$ begin return 'impl-short-' || p_llc_id || '-' || coalesce(p_year::text,'now'); end $$;
create function public.claim_invoice_number(p_facility_id uuid, p_customer_id uuid, p_date date default current_date, p_resident_id uuid default null,
  p_billing_profile_id uuid default null, p_payer_alias_id uuid default null, p_period_start date default null, p_period_end date default null, p_notes text default null) returns jsonb
  language plpgsql security definer set search_path = public as $$ begin return jsonb_build_object('impl','claim_long','notes',p_notes); end $$;

-- The 10 server-only stubs.
create function public.apply_cash_allocation(p_payment_id uuid) returns setof text language plpgsql security definer as $$ begin return next 'impl'; end $$;
create function public.apply_cash_allocation_pni(p_pni_transaction_id uuid) returns setof text language plpgsql security definer as $$ begin return next 'impl'; end $$;
create function public.cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean default true) returns jsonb language plpgsql security definer as $$ begin return '{"impl":1}'; end $$;
create function public.anchor_usage_based_next_invoice_date(p_profile_id uuid, p_run_date date default null, p_dry_run boolean default false) returns jsonb language plpgsql security definer as $$ begin return '{"impl":1}'; end $$;
create function public.reconcile_billing_dates(p_run_date date default null, p_mode text default null) returns jsonb language plpgsql security definer as $$ begin return '{"impl":1}'; end $$;
create function public.reconcile_billing_gaps(p_run_date date default null, p_mode text default null, p_max_backbill integer default null) returns jsonb language plpgsql security definer as $$ begin return '{"impl":1}'; end $$;
create function public.resolve_promises_to_pay(p_run_date date default null, p_grace integer default 3, p_dry_run boolean default true) returns jsonb language plpgsql security definer as $$ begin return '{"impl":1}'; end $$;
create function public.build_collections_worklist(p_work_date date default null, p_dry_run boolean default true) returns table(out_section text) language plpgsql security definer as $$ begin return query select 'impl'::text; end $$;
create function public.stage_mastercare_weekly_report(p_force boolean default false) returns text language plpgsql security definer as $$ begin return 'impl'; end $$;
create function public.record_portal_payment(p_allocations jsonb, p_total numeric, p_method text default 'card', p_reference text default null, p_payment_date date default null, p_notes text default null, p_dry_run boolean default true) returns jsonb language plpgsql security definer as $$ begin return '{"impl":1}'; end $$;

-- ACL as read from live: owner + authenticated + service_role, no PUBLIC, no anon.
do $$ declare r record; begin
  for r in select p.oid::regprocedure::text sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname not in ('can_use_billing_money_tables','can_write_billing_data')
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('grant execute on function %s to authenticated, service_role', r.sig);
  end loop;
end $$;

-- Callers that must keep working after the change.
create table public.pay (id uuid primary key default gen_random_uuid());
create table public.pay_alloc_log (n int);
create function public.tg_pay_alloc() returns trigger language plpgsql security definer set search_path = public as $$
  begin perform public.apply_cash_allocation(new.id); insert into pay_alloc_log values (1); return new; end $$;
create trigger pay_alloc after insert on public.pay for each row execute function public.tg_pay_alloc();
grant insert on public.pay to authenticated; grant select on public.pay_alloc_log to authenticated;
-- an INVOKER function like generate_*: runs as the signed-in user, calls claim_invoice_number
create function public.generate_stub(p_llc text) returns text language plpgsql as $$ begin return public.claim_invoice_number(p_llc, 2026); end $$;
grant execute on function public.generate_stub(text) to authenticated, service_role;

-- Probe helpers (execute as the caller; created by postgres, executable by everyone).
create function public._try(q text) returns text language plpgsql as $$
  begin execute q; return 'ok'; exception when others then return sqlstate || ' ' || left(sqlerrm, 60); end $$;
create function public.chk(n text, got text, want text) returns void language plpgsql as $$
  begin if got like want then raise notice 'PASS %', n; else raise notice 'FAIL % (got "%", want "%")', n, got, want; end if; end $$;
grant execute on function public._try(text), public.chk(text, text, text) to public;
create table public.before_md5 as
  select p.oid::regprocedure::text sig, p.proname, md5(p.prosrc) md5 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f';

-- One probe row per function. scope: money / write = client-called wrapper, server = server-only, impl = renamed original.
create table public.probe (scope text, name text, q text);
insert into public.probe values
  ('money','edit_payment_amount',           'select public.edit_payment_amount(gen_random_uuid(), 10)'),
  ('money','unreconcile_deposit',           'select public.unreconcile_deposit(gen_random_uuid())'),
  ('money','reconcile_deposit_to_payment',  'select public.reconcile_deposit_to_payment(gen_random_uuid(), gen_random_uuid())'),
  ('money','reconcile_deposit_to_payments', 'select public.reconcile_deposit_to_payments(gen_random_uuid(), array[gen_random_uuid()])'),
  ('money','match_mastercare_remittance',   'select * from public.match_mastercare_remittance()'),
  ('money','run_collections_automation',    'select public.run_collections_automation()'),
  ('write','claim_invoice_number(short)',   'select public.claim_invoice_number(''LLC-0001'')'),
  ('write','claim_invoice_number(long)',    'select public.claim_invoice_number(gen_random_uuid(), gen_random_uuid())'),
  ('server','apply_cash_allocation',        'select * from public.apply_cash_allocation(gen_random_uuid())'),
  ('server','apply_cash_allocation_pni',    'select * from public.apply_cash_allocation_pni(gen_random_uuid())'),
  ('server','cascade_payment_to_oldest',    'select public.cascade_payment_to_oldest(gen_random_uuid())'),
  ('server','anchor_usage_based_next_invoice_date','select public.anchor_usage_based_next_invoice_date(gen_random_uuid())'),
  ('server','reconcile_billing_dates',      'select public.reconcile_billing_dates()'),
  ('server','reconcile_billing_gaps',       'select public.reconcile_billing_gaps()'),
  ('server','resolve_promises_to_pay',      'select public.resolve_promises_to_pay()'),
  ('server','build_collections_worklist',   'select * from public.build_collections_worklist()'),
  ('server','stage_mastercare_weekly_report','select public.stage_mastercare_weekly_report()'),
  ('server','record_portal_payment',        'select public.record_portal_payment(''[]''::jsonb, 1)'),
  ('impl','edit_payment_amount__impl',      'select public.edit_payment_amount__impl(gen_random_uuid(), 10, null)'),
  ('impl','unreconcile_deposit__impl',      'select public.unreconcile_deposit__impl(gen_random_uuid())'),
  ('impl','run_collections_automation__impl','select public.run_collections_automation__impl()'),
  ('impl','claim_invoice_number__impl(short)','select public.claim_invoice_number__impl(''LLC-0001''::text, null::integer)');
grant select on public.probe to public;
grant select on public.before_md5 to public;
