-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function public.vendor_fill_legacy_name()
returns trigger
language plpgsql
as $fix$
begin
  -- `name` is the legacy NOT NULL column; `display_name` is what the UI writes.
  -- Keep `name` populated on any write path that omits it.
  if nullif(btrim(coalesce(new.name, '')), '') is null then
    new.name := nullif(btrim(coalesce(new.display_name, '')), '');
  end if;

  if nullif(btrim(coalesce(new.display_name, '')), '') is null then
    new.display_name := new.name;
  end if;

  return new;
end;
$fix$;

drop trigger if exists trg_vendor_fill_legacy_name on public.vendor;

create trigger trg_vendor_fill_legacy_name
before insert or update on public.vendor
for each row
execute function public.vendor_fill_legacy_name();
