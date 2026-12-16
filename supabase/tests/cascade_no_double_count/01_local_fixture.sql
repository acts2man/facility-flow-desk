-- Minimal stand-in for the live objects the migration reads or replaces, for a
-- throwaway PostgreSQL cluster (scripts/verify-cascade-no-double-count-sql.sh).
-- Column names and types follow live (read 2026-12-16). Nothing here runs on live.
create role anon; create role authenticated; create role service_role;
set check_function_bodies = off;

create table accounting_invoice (
  id uuid primary key default gen_random_uuid(), number text, resident_id uuid, payer_alias_id uuid,
  total numeric(12,2), amount_paid numeric(12,2) default 0, credits_applied numeric(12,2) default 0,
  write_offs_applied numeric(12,2) default 0, balance numeric(12,2), status text,
  period_start date, due_date date, created_at timestamptz default now(),
  is_soft_deleted boolean default false, voided_at timestamptz, llc_id text, facility_id uuid);

create table accounting_payment (
  id uuid primary key default gen_random_uuid(), llc_id text, facility_id uuid, invoice_id uuid,
  resident_id uuid, customer_id uuid, payer_alias_id uuid, amount numeric(12,2), payment_date date,
  method text, reference_number text, status text default 'completed', notes text,
  cascaded_from_payment_id uuid, posted_by_email text, payment_kind text default 'care',
  bank_transaction_id uuid, check_group_id uuid, transaction_id text unique,
  cash_not_deposited boolean default false, cash_taken_by text, cash_disposition text,
  is_soft_deleted boolean default false, created_at timestamptz default now(), created_by_id text);

create table check_deposit (id uuid primary key default gen_random_uuid(), check_group_id uuid);
create table check_deposit_payment (deposit_id uuid, payment_id uuid);
create table pni_transaction (id uuid primary key default gen_random_uuid(), check_group_id uuid,
  amount numeric, voided_at timestamptz, deleted_at timestamptz);

-- The live trigger's cascade step (the collection-case part is not needed here).
create function payment_clears_collections_queue() returns trigger language plpgsql as $$
begin
  if coalesce(new.is_soft_deleted,false) then return new; end if;
  if new.cascaded_from_payment_id is null then
    perform cascade_payment_to_oldest(new.id, false);
  end if;
  return new;
end $$;
create trigger trg_payment_clears_collections after insert on accounting_payment
  for each row execute function payment_clears_collections_queue();

-- Stand-ins carrying the exact live text the migration replaces.
create function _collector_work(p_uid uuid, p_start date, p_end date) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $function$
  with pay as (
    select p.amount, (coalesce(pa.collections_track,'') = 'mastercare') as is_mc
    from public.accounting_payment p
    left join public.accounting_invoice i on i.id = p.invoice_id
    left join public.payer_alias pa on pa.id = i.payer_alias_id
    where p.cascaded_from_payment_id is null)
  select jsonb_build_object('payments_posted_amount', coalesce((select sum(amount) from pay),0));
$function$;

create function _collector_report(p_start date, p_end date) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $function$
declare v jsonb;
begin
  select jsonb_agg(x) into v from (
    select p.id, p.amount, p.payment_date from public.accounting_payment p
     where p.cascaded_from_payment_id is null) x;
  return v;
end $function$;

create function record_returned_payment(p_payment_id uuid, p_return_date date, p_reason_code text,
  p_note text, p_charge_fee boolean, p_queue_resend boolean, p_dry_run boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $function$
declare v_root uuid := p_payment_id; v_total numeric;
begin
  select amount into v_total from public.accounting_payment where id = v_root;
  return jsonb_build_object('total', v_total);
end $function$;

-- The live body before this migration (credits nothing, never reduces the parent).
create function cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean default true)
returns jsonb language plpgsql as $$ begin return '{}'::jsonb; end $$;
create function check_deposit_expected_amount(p_deposit_id uuid) returns numeric
language sql as $$ select 0::numeric $$;
