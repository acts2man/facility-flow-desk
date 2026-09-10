-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- 1. Stamp the actor at write time so attribution can't be omitted.
alter table collection_effort
  alter column performed_by set default auth.uid();

create or replace function stamp_collection_effort_actor()
returns trigger language plpgsql security definer as $$
begin
  if new.performed_by is null then
    new.performed_by := auth.uid();
  end if;
  return new;
end $$;

drop trigger if exists collection_effort_stamp_actor on collection_effort;
create trigger collection_effort_stamp_actor
  before insert on collection_effort
  for each row execute function stamp_collection_effort_actor();

-- 2. Append-only. A contact record is testimony about what happened;
--    it can be added to, never rewritten or erased.
create or replace function block_collection_effort_mutation()
returns trigger language plpgsql as $$
begin
  raise exception
    'collection_effort is append-only. Log a correcting entry instead of editing or deleting %.',
    coalesce(old.id::text, 'this row')
    using errcode = '42501';
end $$;

drop trigger if exists collection_effort_no_update on collection_effort;
create trigger collection_effort_no_update
  before update on collection_effort
  for each row execute function block_collection_effort_mutation();

drop trigger if exists collection_effort_no_delete on collection_effort;
create trigger collection_effort_no_delete
  before delete on collection_effort
  for each row execute function block_collection_effort_mutation();

-- 3. Match the API surface to the rule.
revoke update, delete on collection_effort from authenticated;
