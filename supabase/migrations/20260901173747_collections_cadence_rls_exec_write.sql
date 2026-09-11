-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table collections_cadence enable row level security;

create policy collections_cadence_read
  on collections_cadence for select
  to authenticated
  using (
    has_finance_access()
    or _current_functional_role() in
       ('executive_director','app_manager','accounting_manager')
  );

create policy collections_cadence_write
  on collections_cadence for update
  to authenticated
  using      (_current_functional_role() in ('executive_director','app_manager'))
  with check (_current_functional_role() in ('executive_director','app_manager'));

revoke insert, delete on collections_cadence from authenticated;

create table if not exists collections_cadence_history (
  id            uuid primary key default gen_random_uuid(),
  cadence_id    uuid not null references collections_cadence(id),
  track         text not null,
  changed_by    uuid,
  changed_by_role text,
  changed_at    timestamptz not null default now(),
  before_value  jsonb not null,
  after_value   jsonb not null
);

alter table collections_cadence_history enable row level security;

create policy collections_cadence_history_read
  on collections_cadence_history for select
  to authenticated
  using (
    has_finance_access()
    or _current_functional_role() in
       ('executive_director','app_manager','accounting_manager')
  );

create or replace function log_collections_cadence_change()
returns trigger language plpgsql security definer as $$
begin
  if to_jsonb(old) - 'updated_at' is distinct from to_jsonb(new) - 'updated_at' then
    insert into collections_cadence_history
      (cadence_id, track, changed_by, changed_by_role, before_value, after_value)
    values
      (new.id, new.track, auth.uid(), _current_functional_role(),
       to_jsonb(old) - 'updated_at', to_jsonb(new) - 'updated_at');
  end if;
  return new;
end $$;

create trigger collections_cadence_audit
  after update on collections_cadence
  for each row execute function log_collections_cadence_change();
