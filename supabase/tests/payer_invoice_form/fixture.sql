create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
set check_function_bodies = off;
create table facility (id uuid primary key default gen_random_uuid(), name text, llc_id text, address text, phone text, licensee_name text, administrator_name text);
create table room (id uuid primary key default gen_random_uuid(), facility_id uuid);
create table bed (id uuid primary key default gen_random_uuid(), room_id uuid, status text, updated_at timestamptz);
create table resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text, status text default 'active', assigned_facility_id uuid,
  placement_type text, medi_cal_cin text, discharge_date date, discharge_type text, discharge_reason text, responsible_party_email text);
create table assignment (id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid, start_date date, end_date date, status text, updated_at timestamptz);
create table insurance_policy (id uuid primary key default gen_random_uuid(), resident_id uuid, policy_name text, policy_number text, status text default 'active', insurance_start_date date, created_at timestamptz default now());
create table payer_alias (id uuid primary key default gen_random_uuid(), alias text not null, canonical text not null unique,
  category text check (category in ('insurance','government','private','other')), active boolean default true,
  billing_type text check (billing_type in ('calendar_based','usage_based')), prepaid boolean default false, proration_allowed boolean default true,
  move_in_proration_allowed boolean, move_out_proration_allowed boolean, hold_adjustment_type text default 'none'
    check (hold_adjustment_type in ('none','recuperative_rules','long_term_rules','hospitalization_only','manual_override')),
  pause_logic_type text, invoice_schedule text, billing_period_direction text check (billing_period_direction in ('forward','reverse')),
  billing_calculation_method text check (billing_calculation_method in ('full_month_flat','daily_rate_by_days','split_15_50_rule','prorate_by_days','manual')),
  max_invoices int, requires_manual_portal_upload boolean default false, manual_only boolean default false, automation_enabled boolean,
  rate_type text check (rate_type in ('daily','monthly','flat_period')), payment_terms_days int, authorization_required boolean, requires_secondary_profile boolean,
  late_fee_enabled boolean, collections_track text check (collections_track in ('private_pay','program_fast','program_slow','mastercare','excluded')), invoice_email text, notes text);
create table accounting_customer (id uuid primary key, llc_id text, name text, canonical_key text,
  payer_type text check (payer_type in ('medi_cal','private_pay','family','agency','insurance','other')), is_active boolean);
create table billing_profile (id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid, payer_name text, status text default 'active',
  billing_active boolean default true, recurring_enabled boolean default true, rate_amount numeric, rate_type text default 'monthly', start_date date, end_date date,
  authorization_start_date date, next_invoice_date date, recurring_frequency text default 'monthly', invoices_generated int, max_invoices int,
  billing_type text, pay_terms text, billing_contact_email text, payer_email text, is_soft_deleted boolean default false);
create table accounting_invoice (id uuid primary key default gen_random_uuid(), llc_id text, facility_id uuid, resident_id uuid, billing_profile_id uuid, payer_alias_id uuid,
  number text, date date, due_date date, period_start date, period_end date, subtotal numeric, tax numeric, total numeric, balance numeric, amount_paid numeric,
  status text, invoice_type text, delivery_status text, delivery_email text, scheduled_send_at timestamptz, notes text, last_edited_at timestamptz, is_soft_deleted boolean default false);
create table invoice_line_item (id uuid primary key default gen_random_uuid(), invoice_id uuid, resident_id uuid, description text, charge_type text, quantity numeric, unit_price numeric, amount numeric, period_start date, period_end date);
create table coverage_lapse_event (id uuid primary key default gen_random_uuid(), resident_id text, billing_profile_id text, status text, paused_billing boolean,
  billing_paused_at timestamptz, created_date timestamptz default now());
create table resident_hold_event (id uuid primary key default gen_random_uuid(), resident_id uuid, status text, hold_reason text, hold_start timestamptz, hold_end timestamptz, return_notes text, updated_at timestamptz);
create table system_alert (id uuid primary key default gen_random_uuid(), resident_id uuid, resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz,
  alert_type text, alert_domain text, severity text, notify_roles text[], facility_id uuid, llc_id text, triggered_by_action text, context_key text, title text, description text,
  action_url text, source_entity_type text, source_entity_id text, promotable boolean not null default true);
create unique index system_alert_open_context_key_uidx on system_alert (context_key) where resolved_at is null;
-- stubs for the parts that do no arithmetic here
create sequence invno;
create function claim_invoice_number(p_llc text, p_year int) returns text language sql as $$ select p_llc||'-INV-'||p_year||'-'||lpad(nextval('invno')::text,4,'0') $$;
create function transfer_invoice_delivery_mode() returns text language sql as $$ select 'auto_send' $$;
create function invoice_overlap_alert_raise(a uuid,b uuid,c uuid,d text,e date,f date,g numeric,h text,i text) returns uuid language sql as $$ select gen_random_uuid() $$;
create function apply_held_cash_to_invoice(a uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
create function can_write_billing_data() returns boolean language sql stable as $$ select true $$;
create function recuperative_stop_date(p uuid) returns date language sql stable as $$ select null::date $$; -- only the recuperative payer has one
