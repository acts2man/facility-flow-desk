-- Local-only stubs (throwaway PG16). Column sets are the ones the migration uses; helper bodies are simplified stand-ins.
create role anon; create role authenticated; create role service_role;
create table public.user_profile (id uuid primary key, email text, is_active boolean, exclude_from_task_assignment boolean, created_at timestamptz default now());
create table public.functional_assignment (user_email text, assigned_role text);
create table public.facility (id uuid primary key, status text, facility_type text, home_number text);
create table public.resident (id uuid primary key, first_name text, last_name text, home uuid);
create table public.lic602_record (id uuid primary key, expiration_date date);
create table public.lic603_record (id uuid primary key, expiration_date date);
create table public.lic625_record (id uuid primary key, expiration_date date);
create table public.tb_test_record (id uuid primary key, expiration_date date);
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_domain text, context_key text, resident_id uuid,
  source_entity_type text, source_entity_id uuid, resolved_at timestamptz);
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text, due_date date,
  priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, status text, source_entity_type text,
  source_entity_id uuid, facility_id uuid, last_activity_at timestamptz, closed_at timestamptz, review_note text, created_at timestamptz default clock_timestamp());
create table public.task_event (task_id uuid, event text, from_status text, to_status text, actor_id uuid, detail text);
create table public.overseer_home (user_id uuid, facility_id uuid);
create function public.normalize_role(text) returns text language sql as $$ select lower($1) $$;
create function public.add_work_days(d date, n int) returns date language sql as $$ select d + n $$;
create function public.appointment_task_home(r uuid) returns uuid language sql as $$ select home from public.resident where id = r $$;
create function public.appointment_task_overseer(f uuid) returns uuid language sql as $$
  select case when count(*) = 1 then min(user_id::text)::uuid end from public.overseer_home where facility_id = f $$;
create function public.overseer__duty_homes(p uuid) returns table (facility_id uuid, home_number text, home_name text) language sql as $$
  select f.id, f.home_number, 'Home ' || f.home_number from public.overseer_home o join public.facility f on f.id = o.facility_id where o.user_id = p $$;
do $$ declare n text; begin
  foreach n in array array['generate_compliance_alerts','sync_compliance_system_alerts','sync_income_followup_alerts','sync_motivecare_prep_alerts',
    'sync_revised_sba_alerts','sync_insurance_address_verify_alerts','sync_insurance_renewal_due_alerts','sync_ils_auth_expiry_alerts',
    'sync_cpr_renewal_alerts','sync_tb_test_alerts','sync_lic_alert_routing'] loop
    execute format('create function public.%I() returns text language sql as $f$ select %L::text $f$', n, n);
  end loop; end $$;
create function public.cpr_renewal_job_failed_alert(text) returns void language sql as $$ select $$;
