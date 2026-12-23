-- Local proof for 20261224123500_transport_charge_after_completion.sql on a
-- throwaway PostgreSQL 16. Minimal tables with the columns the trigger reads;
-- pni_transaction_void_or_delete / transport_ride_pni_description / auth.uid
-- are stubs. Runs the real migration file (function + data block), then the
-- cases. Ends by raising 'PROOF OK' only when every case behaves; the whole
-- batch is rolled back. Run from the repo root:
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/transport_charge_after_completion/01_local_pg16_proof.sql
begin;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create table public.user_profile (id uuid primary key, email text);
create table public.resident (id uuid primary key, first_name text, last_name text, llc_id text);
create table public.pni_transaction (id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text,
  txn_type text, amount numeric, transaction_date date, description text, reimbursable boolean default true,
  notes text, created_by_email text, voided_at timestamptz, deleted_at timestamptz, written_off_at timestamptz, updated_at timestamptz);
create table public.pni_statement (id serial, sent_at timestamptz, transaction_ids uuid[]);
create table public.resident_transportation (
  id uuid primary key default gen_random_uuid(), resident_id uuid,
  status text default 'scheduled', appointment_date date default '2026-12-01',
  who_pays text, resident_pay_method text, driver_id uuid, driver_other_name text, driver_other_rate numeric,
  total_hours numeric, wheelchair boolean, extra_mileage_amount numeric, llc_id text,
  driver_pay_amount numeric, override_total numeric, calculated_total numeric,
  contractor_payment_id uuid, pni_transaction_id uuid,
  ride_total numeric generated always as (coalesce(override_total, calculated_total)) stored,
  payout_amount numeric generated always as (coalesce(driver_pay_amount, override_total, calculated_total)) stored,
  payout_status text generated always as (case
    when contractor_payment_id is not null then 'paid'
    when status = 'cancelled' then 'excluded'
    when who_pays is null then 'payer_not_set'
    when driver_pay_amount = 0 then 'excluded'
    when who_pays = 'llc' then 'unpaid'
    when who_pays = 'resident_rp' and resident_pay_method = 'backbill' then 'unpaid'
    else 'excluded' end) stored);
create function public.transport_ride_pni_description(r public.resident_transportation) returns text
  language sql as $$ select 'Transportation ' || r.appointment_date::text $$;
create function public.pni_transaction_void_or_delete(p uuid, mode text, reason text, actor text) returns jsonb
  language plpgsql as $$ begin
    if mode = 'delete' then update public.pni_transaction set deleted_at = now() where id = p;
    else update public.pni_transaction set voided_at = now() where id = p; end if;
    return '{}'::jsonb; end $$;
insert into public.resident values
  ('00000000-0000-0000-0000-000000000001','Test','One','LLC-0012');
-- the three rides the data block targets, as read on live 2026-12-23
insert into public.resident_transportation (id, resident_id, status, who_pays, resident_pay_method, calculated_total, driver_pay_amount) values
  ('6251bfd8-f938-4136-8748-9a8c5d00191b','00000000-0000-0000-0000-000000000001','completed','resident_rp','backbill',0,null),
  ('83274020-235b-4c14-9ea7-d047a923d26d','00000000-0000-0000-0000-000000000001','completed','resident_rp','backbill',0,null),
  ('d305ee43-410d-4058-a65b-9be0591b96a9','00000000-0000-0000-0000-000000000001','completed',null,null,150,50);
-- an existing live charge on a still-scheduled ride (like two on live): must be kept
insert into public.pni_transaction (id, resident_id, llc_id, txn_type, amount, transaction_date, description)
  values ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-000000000001','LLC-0012','purchase',75,'2026-12-01','Transportation 2026-12-01');
insert into public.resident_transportation (id, resident_id, status, who_pays, resident_pay_method, calculated_total, pni_transaction_id)
  values ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000001','scheduled','resident_rp','backbill',75,'00000000-0000-0000-0000-0000000000aa');

\i supabase/migrations/20261224123500_transport_charge_after_completion.sql
create trigger trg_transport_ride_pni_sync before insert or delete or update on public.resident_transportation
  for each row execute function public.transport_ride_pni_sync();

do $$
declare r record; v uuid; c record;
begin
  -- data block results (it ran before the trigger existed here, so no charge yet for 2b)
  select * into r from public.resident_transportation where id = '6251bfd8-f938-4136-8748-9a8c5d00191b';
  if r.who_pays <> 'llc' or r.resident_pay_method is not null or r.driver_pay_amount <> 0 or r.payout_status <> 'excluded' then raise exception 'FAIL 2a ride 1 %', row_to_json(r); end if;
  select * into r from public.resident_transportation where id = '83274020-235b-4c14-9ea7-d047a923d26d';
  if r.who_pays <> 'llc' or r.payout_status <> 'excluded' then raise exception 'FAIL 2a ride 2'; end if;
  select * into r from public.resident_transportation where id = 'd305ee43-410d-4058-a65b-9be0591b96a9';
  if r.who_pays <> 'resident_rp' or r.resident_pay_method <> 'backbill' or r.payout_amount <> 50 or r.payout_status <> 'unpaid' or r.ride_total <> 150 then raise exception 'FAIL 2b %', row_to_json(r); end if;

  -- A. scheduled backbill ride saved: NO charge
  insert into public.resident_transportation (resident_id, status, who_pays, resident_pay_method, calculated_total)
    values ('00000000-0000-0000-0000-000000000001','scheduled','resident_rp','backbill',150) returning id into v;
  if (select pni_transaction_id from public.resident_transportation where id = v) is not null then raise exception 'FAIL A: charged before completion'; end if;
  -- B. edit while scheduled: still none
  update public.resident_transportation set override_total = 120 where id = v;
  if (select pni_transaction_id from public.resident_transportation where id = v) is not null then raise exception 'FAIL B'; end if;
  -- C. marked completed: charge created at the resident charge
  update public.resident_transportation set status = 'completed' where id = v;
  select p.* into c from public.pni_transaction p join public.resident_transportation t on t.pni_transaction_id = p.id where t.id = v;
  if c.amount is distinct from 120 or c.llc_id <> 'LLC-0012' then raise exception 'FAIL C %', row_to_json(c); end if;
  -- D. completed ride entered after the fact: charged at once
  insert into public.resident_transportation (resident_id, status, who_pays, resident_pay_method, calculated_total)
    values ('00000000-0000-0000-0000-000000000001','completed','resident_rp','backbill',90) returning id into v;
  if (select p.amount from public.pni_transaction p join public.resident_transportation t on t.pni_transaction_id = p.id where t.id = v) is distinct from 90 then raise exception 'FAIL D'; end if;
  -- E. existing live charge on a scheduled ride: kept, and follows an amount edit
  update public.resident_transportation set override_total = 80 where id = '00000000-0000-0000-0000-0000000000a1';
  select * into c from public.pni_transaction where id = '00000000-0000-0000-0000-0000000000aa';
  if c.amount <> 80 or c.deleted_at is not null or c.voided_at is not null then raise exception 'FAIL E %', row_to_json(c); end if;
  if (select pni_transaction_id from public.resident_transportation where id = '00000000-0000-0000-0000-0000000000a1') is distinct from '00000000-0000-0000-0000-0000000000aa'::uuid then raise exception 'FAIL E link'; end if;
  -- F. payer changed to company on the existing charge: removed (old behaviour)
  update public.resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-0000000000a1';
  if (select deleted_at from public.pni_transaction where id = '00000000-0000-0000-0000-0000000000aa') is null then raise exception 'FAIL F'; end if;
  -- G. 2b ride re-saved now that the trigger exists (what live does inside the migration): $150 charge
  update public.resident_transportation set who_pays = null, resident_pay_method = null where id = 'd305ee43-410d-4058-a65b-9be0591b96a9';
  update public.resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = 'd305ee43-410d-4058-a65b-9be0591b96a9';
  if (select p.amount from public.pni_transaction p join public.resident_transportation t on t.pni_transaction_id = p.id where t.id = 'd305ee43-410d-4058-a65b-9be0591b96a9') is distinct from 150 then raise exception 'FAIL G'; end if;

  -- X1. sent-statement path on a SCHEDULED ride with live charge: void + replace still happens
  insert into public.pni_transaction (id, resident_id, llc_id, txn_type, amount, transaction_date, description)
    values ('00000000-0000-0000-0000-0000000000bb','00000000-0000-0000-0000-000000000001','LLC-0012','purchase',60,'2026-12-01','Transportation 2026-12-01');
  insert into public.pni_statement (sent_at, transaction_ids) values (now(), array['00000000-0000-0000-0000-0000000000bb'::uuid]);
  set session_replication_role = replica;
  insert into public.resident_transportation (id, resident_id, status, who_pays, resident_pay_method, calculated_total, pni_transaction_id)
    values ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-000000000001','scheduled','resident_rp','backbill',60,'00000000-0000-0000-0000-0000000000bb');
  set session_replication_role = origin;
  update public.resident_transportation set override_total = 65 where id = '00000000-0000-0000-0000-0000000000b1';
  select p.* into c from public.pni_transaction p join public.resident_transportation t on t.pni_transaction_id = p.id where t.id = '00000000-0000-0000-0000-0000000000b1';
  if c.id = '00000000-0000-0000-0000-0000000000bb' or c.amount <> 65 or c.voided_at is not null then raise exception 'FAIL X1 %', row_to_json(c); end if;
  if (select voided_at from public.pni_transaction where id='00000000-0000-0000-0000-0000000000bb') is null then raise exception 'FAIL X1 old not voided'; end if;
  -- X2. scheduled -> cancelled with no charge: nothing; then back to scheduled: nothing; completed: charged once; re-save: same charge
  insert into public.resident_transportation (resident_id, status, who_pays, resident_pay_method, calculated_total)
    values ('00000000-0000-0000-0000-000000000001','scheduled','resident_rp','backbill',40) returning id into v;
  update public.resident_transportation set status='cancelled' where id=v;
  update public.resident_transportation set status='scheduled' where id=v;
  if (select pni_transaction_id from public.resident_transportation where id=v) is not null then raise exception 'FAIL X2a'; end if;
  update public.resident_transportation set status='completed' where id=v;
  update public.resident_transportation set status='completed' where id=v;
  if (select count(*) from public.pni_transaction where amount=40) <> 1 then raise exception 'FAIL X2 dup'; end if;
  -- X3. completed -> scheduled keeps charge
  update public.resident_transportation set status='scheduled' where id=v;
  if (select pni_transaction_id from public.resident_transportation where id=v) is null then raise exception 'FAIL X3'; end if;
  -- X4. odd status value: no new charge
  insert into public.resident_transportation (resident_id, status, who_pays, resident_pay_method, calculated_total)
    values ('00000000-0000-0000-0000-000000000001','Completed','resident_rp','backbill',33) returning id into v;
  if (select pni_transaction_id from public.resident_transportation where id=v) is not null then raise exception 'FAIL X4'; end if;
  -- X5. scheduled paid ride, no charge, marked completed: no charge (paid rule)
  insert into public.resident_transportation (resident_id, status, who_pays, resident_pay_method, calculated_total, contractor_payment_id)
    values ('00000000-0000-0000-0000-000000000001','scheduled','resident_rp','backbill',44, gen_random_uuid()) returning id into v;
  update public.resident_transportation set status='completed' where id=v;
  if (select pni_transaction_id from public.resident_transportation where id=v) is not null then raise exception 'FAIL X5'; end if;
  -- H. data block re-run is a no-op (rows no longer match their guards)
  if exists (select 1 from public.resident_transportation
              where id in ('6251bfd8-f938-4136-8748-9a8c5d00191b','83274020-235b-4c14-9ea7-d047a923d26d')
                and who_pays = 'resident_rp' and resident_pay_method = 'backbill' and driver_pay_amount is null)
     or exists (select 1 from public.resident_transportation
              where id = 'd305ee43-410d-4058-a65b-9be0591b96a9' and who_pays is null) then
    raise exception 'FAIL H: a data guard would match again';
  end if;
  raise exception 'PROOF OK';
end $$;
rollback;
