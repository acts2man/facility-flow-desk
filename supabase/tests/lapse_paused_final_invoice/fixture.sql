create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create table facility (id uuid primary key default gen_random_uuid(), name text, llc_id text, address text);
create table room (id uuid primary key default gen_random_uuid(), facility_id uuid);
create table bed (id uuid primary key default gen_random_uuid(), room_id uuid, status text, updated_at timestamptz);
create table resident (id uuid primary key default gen_random_uuid(), first_name text, status text default 'active', assigned_facility_id uuid,
  discharge_date date, discharge_type text, discharge_reason text, responsible_party_email text);
create table assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, start_date date, end_date date, status text, updated_at timestamptz);
create table payer_alias (id uuid primary key default gen_random_uuid(), alias text, canonical text, billing_type text, prepaid boolean, manual_only boolean,
  invoice_schedule text, hold_adjustment_type text, payment_terms_days int, invoice_email text);
create table billing_profile (id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid, payer_name text, status text default 'active',
  billing_active boolean default true, recurring_enabled boolean default true, rate_amount numeric, rate_type text default 'monthly', start_date date, end_date date,
  pay_terms text, billing_contact_email text, payer_email text, is_soft_deleted boolean default false);
create table accounting_invoice (id uuid primary key default gen_random_uuid(), llc_id text, facility_id uuid, resident_id uuid, billing_profile_id uuid, payer_alias_id uuid,
  number text, date date, due_date date, period_start date, period_end date, subtotal numeric, tax numeric, total numeric, balance numeric, amount_paid numeric,
  status text, invoice_type text, delivery_status text, delivery_email text, scheduled_send_at timestamptz, notes text, last_edited_at timestamptz, is_soft_deleted boolean default false);
create table invoice_line_item (id uuid primary key default gen_random_uuid(), invoice_id uuid, resident_id uuid, description text, charge_type text, quantity numeric, unit_price numeric, amount numeric, period_start date, period_end date);
create table coverage_lapse_event (id uuid primary key default gen_random_uuid(), resident_id text, billing_profile_id text, status text, paused_billing boolean,
  billing_paused_at timestamptz, created_date timestamptz default now(), lapse_start_date date);
create table resident_hold_event (id uuid primary key default gen_random_uuid(), resident_id uuid, status text, hold_start timestamptz, hold_end timestamptz, return_notes text, updated_at timestamptz);
create table system_alert (id uuid primary key default gen_random_uuid(), resident_id uuid, resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
create sequence invno;
create function claim_invoice_number(p_llc text, p_year int) returns text language sql as $$ select p_llc||'-INV-'||p_year||'-'||lpad(nextval('invno')::text,4,'0') $$;
create function transfer_invoice_delivery_mode() returns text language sql as $$ select 'auto_send' $$;
create function invoice_overlap_alert_raise(a uuid,b uuid,c uuid,d text,e date,f date,g numeric,h text,i text) returns uuid language sql as $$ select gen_random_uuid() $$;
create function apply_transfer_hold_adjustment(ps date, pe date, holds jsonb, t text, daily numeric) returns jsonb language sql as $$
  select jsonb_build_object('amount', round(daily*((pe-ps)+1),2), 'billable_days', (pe-ps)+1, 'adjusted', false) $$;
create function can_write_billing_data() returns boolean language sql stable as $$ select coalesce(current_setting('test.reader',true),'on')='on' $$;
CREATE OR REPLACE FUNCTION public.invoice_period_overlaps(p_profile_id uuid, p_payer_alias_id uuid, p_start date, p_end date)
 RETURNS TABLE(invoice_id uuid, invoice_number text, period_start date, period_end date, total numeric, status text, invoice_type text)
 LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $function$
  select i.id, i.number, i.period_start, i.period_end, i.total, i.status, i.invoice_type
    from public.accounting_invoice i
   where i.billing_profile_id = p_profile_id
     and (p_payer_alias_id is null or i.payer_alias_id = p_payer_alias_id)
     and coalesce(i.status, '') not in ('void', 'credit_memo')
     and i.invoice_type is distinct from 'credit_memo'
     and coalesce(i.is_soft_deleted, false) = false
     and i.period_start is not null and i.period_end is not null
     and p_start is not null and p_end is not null
     and p_start <= i.period_end and p_end >= i.period_start
   order by i.period_start, i.number; $function$;
CREATE OR REPLACE FUNCTION public.invoice_period_overlap(p_profile_id uuid, p_payer_alias_id uuid, p_start date, p_end date)
 RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $function$
  select exists (select 1 from public.invoice_period_overlaps(p_profile_id, p_payer_alias_id, p_start, p_end)); $function$;

-- data: two homes, MasterCare LT alias, private pay alias
insert into facility values ('f0000000-0000-0000-0000-00000000000a','#1 Old Home','LLC-A',''),('f0000000-0000-0000-0000-00000000000b','#2 New Home','LLC-B','');
insert into room values ('a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000a'),('a0000000-0000-0000-0000-00000000000b','f0000000-0000-0000-0000-00000000000b');
insert into payer_alias (id, alias, canonical, billing_type, prepaid, manual_only) values
 ('c0000000-0000-0000-0000-000000000001','MasterCare Long-Term','mastercare_long_term','usage_based',false,false),
 ('c0000000-0000-0000-0000-000000000002','Other usage payer','kaiser','usage_based',false,false);

-- make_case(tag, alias, last_billed_end, paused_at, billing_active)
create function make_case(p_tag int, p_alias uuid, p_last date, p_paused timestamptz, p_active boolean, p_lapse boolean default true) returns uuid language plpgsql as $$
declare r uuid := gen_random_uuid(); b uuid := gen_random_uuid(); p uuid := gen_random_uuid(); b2 uuid := gen_random_uuid();
begin
  insert into resident (id, first_name, assigned_facility_id) values (r, 'case'||p_tag, 'f0000000-0000-0000-0000-00000000000a');
  insert into bed values (b,'a0000000-0000-0000-0000-00000000000a','occupied'),(b2,'a0000000-0000-0000-0000-00000000000b','vacant');
  insert into assignment (resident_id, bed_id, start_date, status) values (r, b, '2025-01-01', 'active');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, billing_active, recurring_enabled, rate_amount, start_date)
    values (p, r, p_alias, (select alias from payer_alias where id=p_alias), p_active, p_active, 6000, '2025-01-01');
  insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id, number, period_start, period_end, total, balance, status)
    values ('LLC-A','f0000000-0000-0000-0000-00000000000a', r, p, p_alias, 'PRIOR-'||p_tag, date_trunc('month', p_last)::date, p_last, 6000, 0, 'paid');
  if p_lapse then
    insert into coverage_lapse_event (resident_id, billing_profile_id, status, paused_billing, billing_paused_at, created_date)
      values (r::text, p::text, 'open', p_paused is not null, p_paused, coalesce(p_paused, now()) );
  end if;
  return r;
end $$;
