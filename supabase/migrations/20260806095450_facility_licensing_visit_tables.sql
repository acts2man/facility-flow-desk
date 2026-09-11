-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================
-- Licensing / LPA visit tracking (CCLD)
-- Parent: facility_licensing_visit
-- Children: allegations, deficiencies, civil penalties
-- Additive only.
-- ============================================================

create table if not exists public.facility_licensing_visit (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid not null references public.facility(id) on delete cascade,

  visit_date date not null,
  visit_type text not null check (visit_type in
    ('complaint_investigation','facility_evaluation','poc_followup','annual_inspection',
     'pre_licensing','case_management','exclusion','meeting','other')),
  form_type text check (form_type in
    ('LIC809','LIC809D','LIC9099','LIC9099C','LIC421FC','LIC811','other')),
  announced boolean not null default false,

  -- complaint header (LIC 9099)
  complaint_control_number text,
  complaint_received_date date,

  -- facility snapshot as printed on the report
  ccld_facility_number text,
  facility_type_code text,
  administrator_of_record text,
  capacity_at_visit integer,
  census_at_visit integer,
  met_with text,

  time_began time,
  time_completed time,

  -- CCLD staff
  lpa_name text,
  lpa_phone text,
  supervisor_name text,
  supervisor_phone text,
  regional_office text,

  -- outcome
  outcome text check (outcome in
    ('substantiated','unsubstantiated','inconclusive','needs_further_investigation',
     'no_deficiencies','deficiencies_cited','pending','other')),
  estimated_days_to_completion integer,
  narrative text,

  facility_rep_signature_name text,
  facility_rep_signature_date date,

  -- internal follow-up
  internal_status text not null default 'open' check (internal_status in
    ('open','in_progress','awaiting_ccld','closed')),
  internal_owner_staff_id uuid references public.staff(id) on delete set null,
  next_action text,
  next_action_due_date date,

  document_urls text[],
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flv_facility on public.facility_licensing_visit(facility_id);
create index if not exists idx_flv_date on public.facility_licensing_visit(visit_date desc);
create index if not exists idx_flv_control on public.facility_licensing_visit(complaint_control_number);
create index if not exists idx_flv_next_action on public.facility_licensing_visit(next_action_due_date);


create table if not exists public.facility_licensing_allegation (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.facility_licensing_visit(id) on delete cascade,
  allegation_number integer,
  allegation_text text not null,
  finding text check (finding in
    ('substantiated','unsubstantiated','inconclusive','needs_further_investigation','pending')),
  finding_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_fla_visit on public.facility_licensing_allegation(visit_id);


create table if not exists public.facility_licensing_deficiency (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.facility_licensing_visit(id) on delete cascade,
  deficiency_type text check (deficiency_type in ('type_a','type_b','other')),
  section_cited text,
  regulation_title text,
  deficiency_text text,
  poc_text text,
  poc_due_date date,
  is_repeat_violation boolean not null default false,
  prior_citation_date date,
  status text not null default 'open' check (status in
    ('open','poc_submitted','cleared','appealed','overturned')),
  date_poc_submitted date,
  date_cleared date,
  cleared_by_visit_id uuid references public.facility_licensing_visit(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_fld_visit on public.facility_licensing_deficiency(visit_id);
create index if not exists idx_fld_poc_due on public.facility_licensing_deficiency(poc_due_date);
create index if not exists idx_fld_status on public.facility_licensing_deficiency(status);


create table if not exists public.facility_licensing_penalty (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.facility_licensing_visit(id) on delete cascade,
  deficiency_id uuid references public.facility_licensing_deficiency(id) on delete set null,
  penalty_basis text not null check (penalty_basis in
    ('failure_to_correct','repeat_violation','immediate','other')),
  section_cited text,
  assessed_date date,
  prior_report_date date,
  rate_per_day numeric(12,2),
  number_of_days integer,
  total_amount numeric(12,2),
  daily_penalty_start_date date,
  daily_penalty_end_date date,
  is_continuation boolean not null default false,
  continuation_first_assessed_date date,
  paid boolean not null default false,
  paid_date date,
  payment_reference text,
  appealed boolean not null default false,
  appeal_outcome text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flp_visit on public.facility_licensing_penalty(visit_id);
create index if not exists idx_flp_unpaid on public.facility_licensing_penalty(paid) where paid = false;


-- triggers + RLS
do $$
declare t text;
begin
  foreach t in array array[
    'facility_licensing_visit','facility_licensing_allegation',
    'facility_licensing_deficiency','facility_licensing_penalty'
  ] loop
    execute format('drop trigger if exists trg_%s_updated_at on public.%I', t, t);
    execute format('create trigger trg_%s_updated_at before update on public.%I
                    for each row execute function public.set_updated_at()', t, t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t||'_authenticated_all', t);
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)',
                   t||'_authenticated_all', t);
  end loop;
end $$;

notify pgrst, 'reload schema';
