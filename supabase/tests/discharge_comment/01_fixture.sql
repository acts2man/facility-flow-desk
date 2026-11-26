-- Disposable schema for a synthetic resident and the existing audit contract.
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create table public.user_profile (id uuid primary key, is_active boolean, is_admin boolean, role text, department text);
create function public.effective_actor_uuid() returns uuid language sql as $$ select auth.uid() $$;
create table public.resident (
  id uuid primary key, status text, discharge_reason text, discharge_type text, discharge_date date,
  assigned_facility_id uuid, is_soft_deleted boolean default false, updated_at timestamptz default now()
);
create table public.audit_log (occurred_at timestamptz, actor_id uuid, action text, entity_type text, entity_id text, field_changes jsonb);
create function public.test_audit() returns trigger language plpgsql as $$
begin
  if current_setting('fixture.skip_audit', true) is distinct from 'on' then
    insert into public.audit_log values (now(), public.effective_actor_uuid(), 'update', 'resident', new.id::text,
      jsonb_build_object('discharge_reason', jsonb_build_object('old', old.discharge_reason, 'new', new.discharge_reason)));
  end if;
  return new;
end;
$$;
create trigger test_resident_audit after update on public.resident for each row execute function public.test_audit();
create function public.test_lifecycle_must_not_run() returns trigger language plpgsql as $$
begin raise exception 'A discharge lifecycle trigger was invoked'; end;
$$;
create trigger test_discharge_transition after update on public.resident for each row
  when (old.status is distinct from new.status and new.status in ('discharged', 'deceased')
    and coalesce(old.status, '') not in ('discharged', 'deceased'))
  execute function public.test_lifecycle_must_not_run();
create trigger test_placement_lifecycle after update of status, discharge_date, is_soft_deleted on public.resident
  for each row execute function public.test_lifecycle_must_not_run();
