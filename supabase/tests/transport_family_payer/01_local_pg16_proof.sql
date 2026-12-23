-- Local proof for 20261224110700_transport_family_payer.sql on a throwaway
-- PostgreSQL 16. A minimal resident_transportation with the live payer CHECKs
-- and generated columns (read from live 2026-12-23), then the migration, then
-- the cases. Run: psql -v ON_ERROR_STOP=1 -f this file (it ends by raising
-- 'PROOF OK' only when every case behaves).
begin;
create table public.resident_transportation (
  id serial primary key,
  status text default 'scheduled',
  who_pays text, resident_pay_method text, driver_id uuid,
  driver_pay_amount numeric, override_total numeric, calculated_total numeric,
  contractor_payment_id uuid, pni_transaction_id uuid,
  ride_total numeric generated always as (coalesce(override_total, calculated_total)) stored,
  payout_status text generated always as (case
    when contractor_payment_id is not null then 'paid'
    when status = 'cancelled' then 'excluded'
    when who_pays is null then 'payer_not_set'
    when driver_pay_amount = 0 then 'excluded'
    when who_pays = 'llc' then 'unpaid'
    when who_pays = 'resident_rp' and resident_pay_method = 'backbill' then 'unpaid'
    else 'excluded' end) stored,
  constraint resident_transportation_who_pays_check check (who_pays is null or who_pays = any (array['llc','resident_rp','motivecare','home_covered'])),
  constraint resident_transportation_resident_pay_method_check check (((not (who_pays is distinct from 'resident_rp')) = (resident_pay_method is not null)) and (resident_pay_method is null or resident_pay_method = any (array['backbill','pays_company_directly'])))
);
do $$ begin
  begin insert into public.resident_transportation (who_pays) values ('family'); raise exception 'before: family accepted';
  exception when check_violation then null; end;
end $$;
\i supabase/migrations/20261224110700_transport_family_payer.sql
do $$
declare s text;
begin
  insert into public.resident_transportation (who_pays) values ('family') returning payout_status into s;
  if s <> 'excluded' then raise exception 'family payout_status %', s; end if;
  begin insert into public.resident_transportation (who_pays, driver_id) values ('family', gen_random_uuid()); raise exception 'family with driver accepted';
  exception when check_violation then null; end;
  begin insert into public.resident_transportation (who_pays, driver_pay_amount) values ('family', 50); raise exception 'family with pay accepted';
  exception when check_violation then null; end;
  begin insert into public.resident_transportation (who_pays, pni_transaction_id) values ('family', gen_random_uuid()); raise exception 'family with PNI accepted';
  exception when check_violation then null; end;
  begin insert into public.resident_transportation (who_pays, resident_pay_method) values ('family', 'backbill'); raise exception 'family with method accepted';
  exception when check_violation then null; end;
  -- other payers unchanged
  insert into public.resident_transportation (who_pays, resident_pay_method, driver_id, driver_pay_amount, override_total) values ('resident_rp','backbill', gen_random_uuid(), 50, 150) returning payout_status into s;
  if s <> 'unpaid' then raise exception 'backbill payout_status %', s; end if;
  insert into public.resident_transportation (who_pays, driver_id, driver_pay_amount) values ('llc', gen_random_uuid(), 50);
  begin insert into public.resident_transportation (who_pays) values ('bogus'); raise exception 'bogus accepted';
  exception when check_violation then null; end;
  raise exception 'PROOF OK';
end $$;
