-- Resident TB test record (Compliance tab, next to LIC 602 / 603 / 625) and the "HIV/AIDS" health flag.
--
-- WHO CAN READ / WRITE
--   tb_test_record: same seats as lic625_record = public.can_open_resident_records() (primary role compliance_manager, executive_director,
--     office_manager, app_manager, accounting_manager, resident_services_coordinator, placement_agent, or the "Residents" tab grant).
--     Read, add and edit; NO delete policy. anon and PUBLIC hold nothing.
--   HIV/AIDS flag: a RESTRICTIVE policy on health_flag and resident_health_flag hides every HIV/AIDS row (and refuses writing one)
--     unless public.can_manage_sensitive_resident_data() (the seats that already edit medications / MAR: app_manager, it_department,
--     executive_director, office_manager, compliance_manager, home_admin, home_director, resident_services_coordinator, active login only).
--     Caregivers, overseers, placement, accounting and everyone else read zero such rows, so the flag never reaches bed cards,
--     face sheets, lists or exports for them. The flag is never written into an alert, task, email or note by anything here.
-- Nothing is dropped. Billing and occupancy are not touched.

create table if not exists public.tb_test_record (
  id uuid primary key default gen_random_uuid(),
  resident_id text not null,
  test_date date not null,
  expiration_date date not null,
  result text not null check (result in ('pass', 'fail')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tb_test_record_dates_check check (expiration_date >= test_date)
);
create index if not exists tb_test_record_resident_idx on public.tb_test_record (resident_id, created_at desc);

alter table public.tb_test_record enable row level security;
revoke all on public.tb_test_record from public, anon;
revoke truncate, references, trigger, delete on public.tb_test_record from authenticated;
grant select, insert, update on public.tb_test_record to authenticated;

create policy tb_test_record_select on public.tb_test_record for select to authenticated
  using ((select public.can_open_resident_records()));
create policy tb_test_record_insert on public.tb_test_record for insert to authenticated
  with check ((select public.can_open_resident_records()));
create policy tb_test_record_update on public.tb_test_record for update to authenticated
  using ((select public.can_open_resident_records())) with check ((select public.can_open_resident_records()));

-- HIV/AIDS catalog flag.
insert into public.health_flag (name)
select 'HIV/AIDS' where not exists (select 1 from public.health_flag where upper(btrim(name)) = 'HIV/AIDS');

create policy hiv_aids_flag_gate on public.health_flag as restrictive for all to authenticated
  using (replace(upper(btrim(coalesce(name, ''))), ' ', '') not in ('HIV/AIDS', 'HIV', 'AIDS', 'HIV-AIDS', 'AIDS/HIV')
         or (select public.can_manage_sensitive_resident_data()))
  with check (replace(upper(btrim(coalesce(name, ''))), ' ', '') not in ('HIV/AIDS', 'HIV', 'AIDS', 'HIV-AIDS', 'AIDS/HIV')
         or (select public.can_manage_sensitive_resident_data()));

create policy hiv_aids_flag_gate on public.resident_health_flag as restrictive for all to authenticated
  using (replace(upper(btrim(coalesce(health_flag_name, ''))), ' ', '') not in ('HIV/AIDS', 'HIV', 'AIDS', 'HIV-AIDS', 'AIDS/HIV')
         or (select public.can_manage_sensitive_resident_data()))
  with check (replace(upper(btrim(coalesce(health_flag_name, ''))), ' ', '') not in ('HIV/AIDS', 'HIV', 'AIDS', 'HIV-AIDS', 'AIDS/HIV')
         or (select public.can_manage_sensitive_resident_data()));
