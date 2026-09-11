-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================
-- Facility Operations Module: 7 new tables keyed to facility(id)
-- Additive only. No existing table is modified.
-- ============================================================

-- 1. UTILITY ACCOUNTS (SMUD, PG&E, Xfinity, water/sewer, trash)
create table if not exists public.facility_utility_account (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  utility_type text not null check (utility_type in
    ('electric','gas','electric_gas','water','sewer','water_sewer','trash','internet_tv','phone','other')),
  provider text not null,
  account_number text,
  account_holder text,
  parcel_number text,
  portal_url text,
  login_username text,
  password_encrypted text,
  password_last4 text,
  password_updated_at timestamptz,
  recovery_email text,
  contact_phone text,
  autopay boolean not null default false,
  payment_method text check (payment_method in
    ('auto_ach','auto_card','guest_login','check','zelle','manual','other')),
  paying_bank_label text,
  due_day text,
  typical_amount numeric(12,2),
  status text not null default 'active' check (status in ('active','inactive','not_set_up','pending')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_fua_facility on public.facility_utility_account(facility_id);
create index if not exists idx_fua_type on public.facility_utility_account(utility_type);

-- 2. LEASE / LANDLORD / RENT
create table if not exists public.facility_lease (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  landlord_name text,
  landlord_phone text,
  landlord_email text,
  landlord_address text,
  is_related_party boolean not null default false,
  monthly_rent numeric(12,2),
  rent_effective_year integer,
  payment_method text check (payment_method in ('ach','check','zelle','wire','auto_debit','other')),
  payment_due_day smallint,
  lease_start_date date,
  lease_end_date date,
  deposit_amount numeric(12,2),
  status text not null default 'active' check (status in ('active','ended','pending')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flease_facility on public.facility_lease(facility_id);
create unique index if not exists uq_flease_one_active
  on public.facility_lease(facility_id) where status = 'active';

-- 3. LICENSES (CCLD/RCFE renewal + PIN, business license standing, filing dates)
create table if not exists public.facility_license (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  license_type text not null check (license_type in
    ('ccld_rcfe','city_business_license','county_business_license','fire_clearance','other')),
  issuing_authority text,
  license_number text,
  pin_code text,
  pin_year integer,
  standing text check (standing in ('good','suspended','expired','pending','revoked','closed')),
  filing_date date,
  issue_date date,
  expiration_date date,
  renewal_due_date date,
  renewal_fee numeric(12,2),
  last_paid_date date,
  statement_of_information_due date,
  portal_url text,
  login_username text,
  password_encrypted text,
  password_last4 text,
  password_updated_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flic_facility on public.facility_license(facility_id);
create index if not exists idx_flic_renewal on public.facility_license(renewal_due_date);

-- 4. ASSOCIATIONS (licensing roster: licensee, admins, overseer, RBHC)
create table if not exists public.facility_association (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  staff_id uuid references public.staff(id) on delete set null,
  person_name text,
  association_role text not null check (association_role in
    ('licensee','administrator','stationed_administrator','overseer_administrator',
     'rbhc','board_member','authorized_representative','other')),
  pin_code text,
  date_associated date,
  date_removed date,
  status text not null default 'active' check (status in ('active','pending','removed')),
  lic500_on_file boolean not null default false,
  background_clearance_date date,
  certificate_expiration_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_assoc_identity check (staff_id is not null or person_name is not null)
);
create index if not exists idx_fassoc_facility on public.facility_association(facility_id);
create index if not exists idx_fassoc_staff on public.facility_association(staff_id);

-- 5. RECURRING SERVICE CONTRACTS (landscaping, pool, pest, fire monitoring, trash)
create table if not exists public.facility_service_contract (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  service_type text not null check (service_type in
    ('landscaping','pool','pest_control','fire_alarm_monitoring','fire_extinguisher',
     'hvac_maintenance','trash','janitorial','elevator','generator','other')),
  vendor_id uuid references public.vendor(id) on delete set null,
  vendor_name text,
  contact_name text,
  contact_phone text,
  contact_email text,
  frequency text check (frequency in
    ('weekly','biweekly','monthly','quarterly','semiannual','annual','as_needed')),
  rate numeric(12,2),
  billing_cycle text,
  contract_start_date date,
  contract_end_date date,
  last_service_date date,
  next_service_date date,
  next_due_date date,
  required_reason text,
  status text not null default 'active' check (status in ('active','inactive','pending','cancelled')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_fsc_facility on public.facility_service_contract(facility_id);
create index if not exists idx_fsc_next_due on public.facility_service_contract(next_due_date);

-- 6. REPAIRS & MAINTENANCE LOG (with warranty tracking)
create table if not exists public.facility_maintenance (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  date_reported date,
  date_completed date,
  status text not null default 'open' check (status in
    ('open','waiting_vendor','completed','under_warranty','preventive_due','cancelled')),
  priority text check (priority in ('emergency','high','normal','low')),
  category text,
  item_equipment text,
  problem_reported text,
  repair_performed text,
  vendor_id uuid references public.vendor(id) on delete set null,
  vendor_name text,
  technician text,
  technician_phone text,
  technician_email text,
  invoice_number text,
  invoice_amount numeric(12,2),
  under_warranty boolean not null default false,
  warranty_months integer,
  warranty_expiration date,
  approved_by text,
  paid boolean not null default false,
  payment_date date,
  payment_method text,
  funding_source text,
  repeat_issue boolean not null default false,
  next_preventive_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_fmaint_facility on public.facility_maintenance(facility_id);
create index if not exists idx_fmaint_status on public.facility_maintenance(status);
create index if not exists idx_fmaint_warranty on public.facility_maintenance(warranty_expiration);

-- 7. FACILITY INSURANCE (distinct from resident insurance_policy)
create table if not exists public.facility_insurance_policy (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,
  llc_id text,
  carrier text,
  policy_number text,
  coverage_type text not null default 'general_liability' check (coverage_type in
    ('general_liability','property','professional_liability','workers_comp',
     'umbrella','auto','crime','cyber','other')),
  is_active boolean not null default true,
  effective_date date,
  expiration_date date,
  premium_total numeric(12,2),
  payment_start_date date,
  number_of_payments integer,
  amount_per_payment numeric(12,2),
  paid_with_facility_id uuid references public.facility(id) on delete set null,
  agent_name text,
  agent_phone text,
  agent_email text,
  status text not null default 'active' check (status in ('active','expired','cancelled','pending')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_fins_facility on public.facility_insurance_policy(facility_id);
create index if not exists idx_fins_expiration on public.facility_insurance_policy(expiration_date);

-- ============================================================
-- updated_at triggers
-- ============================================================
do $$
declare t text;
begin
  foreach t in array array[
    'facility_utility_account','facility_lease','facility_license',
    'facility_association','facility_service_contract',
    'facility_maintenance','facility_insurance_policy'
  ] loop
    execute format('drop trigger if exists trg_%s_updated_at on public.%I', t, t);
    execute format('create trigger trg_%s_updated_at before update on public.%I
                    for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ============================================================
-- RLS
-- ============================================================
do $$
declare t text;
begin
  foreach t in array array[
    'facility_utility_account','facility_lease','facility_license',
    'facility_association','facility_service_contract',
    'facility_maintenance','facility_insurance_policy'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t||'_authenticated_all', t);
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)',
                   t||'_authenticated_all', t);
  end loop;
end $$;

-- ============================================================
-- Credential access log (mirrors ssn_access_log)
-- ============================================================
create table if not exists public.credential_access_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  user_email text,
  action text not null,
  target_table text,
  record_id uuid,
  facility_id uuid,
  success boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.credential_access_log enable row level security;
drop policy if exists credential_access_log_read on public.credential_access_log;
create policy credential_access_log_read on public.credential_access_log
  for select to authenticated using (public._can_access_ssn());

notify pgrst, 'reload schema';
