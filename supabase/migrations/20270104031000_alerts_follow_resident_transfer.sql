-- When a resident's home changes (assigned_facility_id), their OPEN alerts that still point at the
-- OLD home follow them to the new home (and its company). An alert keeps the facility_id / llc_id it
-- was created with, so after a transfer the alert showed under the home the resident had left.
-- Only alerts about the PERSON (compliance forms, insurance, care): billing, task and setup alerts
-- (unpaid invoice, billing gap) stay with the company the charge belongs to.
-- Routing columns only: nothing is resolved, and title, text, severity, roles and tasks are untouched.
-- Alerts already pointing at some other home are left alone. One busy table (resident) per file.
set local lock_timeout = '3s';

create or replace function public.resident_alerts_follow_transfer()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.assigned_facility_id is not null
     and old.assigned_facility_id is not null
     and new.assigned_facility_id is distinct from old.assigned_facility_id then
    update public.system_alert
       set facility_id = new.assigned_facility_id,
           llc_id      = coalesce(new.llc_id, llc_id),
           updated_at  = now()
     where resident_id = new.id
       and resolved_at is null
       and facility_id = old.assigned_facility_id
       and alert_domain in ('compliance', 'insurance')
       and alert_type not like 'coverage_lapse%';
  end if;
  return null;
end;
$$;

revoke all on function public.resident_alerts_follow_transfer() from public, anon, authenticated;

drop trigger if exists trg_resident_alerts_follow_transfer on public.resident;
create trigger trg_resident_alerts_follow_transfer
  after update of assigned_facility_id on public.resident
  for each row
  when (old.assigned_facility_id is distinct from new.assigned_facility_id)
  execute function public.resident_alerts_follow_transfer();
