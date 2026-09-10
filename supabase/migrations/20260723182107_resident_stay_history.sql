-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

create table if not exists public.resident_stay (
  id                  uuid primary key default gen_random_uuid(),
  resident_id         uuid not null references public.resident(id) on delete cascade,
  stay_number         int  not null default 1,
  move_in_date        date,
  move_in_time        time,
  discharge_date      date,
  discharge_reason    text,
  facility_id         uuid,
  llc_id              text,
  placement_type      text,
  is_current          boolean not null default true,
  created_by          uuid,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  notes               text
);

alter table public.resident_stay enable row level security;
create policy authenticated_all on public.resident_stay for all to authenticated using (true) with check (true);

create index if not exists idx_resident_stay_resident on public.resident_stay(resident_id, stay_number);
create unique index if not exists uq_resident_stay_current
  on public.resident_stay(resident_id) where is_current;

drop trigger if exists set_updated_at on public.resident_stay;
create trigger set_updated_at before update on public.resident_stay
  for each row execute function public.set_updated_at();

drop trigger if exists audit_resident_stay on public.resident_stay;
create trigger audit_resident_stay after insert or update or delete on public.resident_stay
  for each row execute function public.record_audit_event();

-- Backfill: one stay row per existing resident, from their current record
insert into public.resident_stay
  (resident_id, stay_number, move_in_date, discharge_date, facility_id, llc_id, placement_type, is_current, notes)
select r.id, 1, r.move_in_date, r.discharge_date, r.assigned_facility_id, r.llc_id, r.placement_type,
       true, 'backfilled from resident record'
from public.resident r
where r.is_soft_deleted = false
  and not exists (select 1 from public.resident_stay s where s.resident_id = r.id);
;
