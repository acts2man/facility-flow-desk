-- TKT-01027: a resident who leaves bed lease for an in-house placement by a
-- manual edit raised no alert, because the only SBA alert
-- (sync_revised_sba_alerts) reads transfers. This raises ONE alert of its own
-- type from the database, so it holds on every save path.
--
-- Writes only system_alert. No invoice, billing profile, assignment, bed or
-- resident value changes. sync_revised_sba_alerts() is not touched, and its
-- 'revised_sba_needed' alerts are a different alert_type. Nothing re-derives
-- this alert nightly, so once resolved it stays resolved.
--
-- Access: system_alert is read by the Alert Center under its existing policies
-- (assigned_role resident_services_coordinator, notify_roles accounting_manager).
-- The function runs as its owner so the alert is written whoever saved the
-- resident; PUBLIC, anon and authenticated cannot call it directly.

create or replace function public.raise_sba_required_on_bed_lease_exit()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if old.placement_type = 'bed_lease'
     and new.placement_type is not null
     and new.placement_type <> 'bed_lease'
     and coalesce(new.is_soft_deleted, false) = false
     and new.status not in ('deceased','discharged','voluntary_left','evicted','archived')
     and not exists (
       select 1 from public.system_alert s2
       where s2.context_key = 'sba_required_bed_lease_exit_' || new.id
         and s2.resolved_at is null
     )
  then
    insert into public.system_alert (
      alert_type, alert_domain, severity, assigned_role, notify_roles,
      resident_id, facility_id, triggered_at, triggered_by_action,
      context_key, title, description, action_url
    ) values (
      'sba_required_bed_lease_exit',
      'billing',
      'warning',
      'resident_services_coordinator',
      array['accounting_manager']::text[],
      new.id,
      new.assigned_facility_id,
      now(),
      'resident_placement_type_changed',
      'sba_required_bed_lease_exit_' || new.id,
      'New SBA required after leaving bed lease',
      coalesce(new.first_name, '') || ' ' || coalesce(new.last_name, '')
        || ' moved from bed lease to an in-house placement on '
        || to_char((now() at time zone 'America/Los_Angeles')::date, 'Mon DD, YYYY')
        || '. A new SBA is required for the in-house placement. Upload it or record why none is needed.',
      '/residents/' || new.id || '?tab=billing'
    );
  end if;
  return new;
end;
$fn$;

revoke all on function public.raise_sba_required_on_bed_lease_exit() from public, anon, authenticated;

drop trigger if exists trg_sba_required_on_bed_lease_exit on public.resident;
create trigger trg_sba_required_on_bed_lease_exit
  after update of placement_type on public.resident
  for each row
  when (old.placement_type = 'bed_lease' and new.placement_type is not null and new.placement_type <> 'bed_lease')
  execute function public.raise_sba_required_on_bed_lease_exit();
