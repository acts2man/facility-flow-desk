-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

create or replace function public.stamp_first_response()
returns trigger language plpgsql security definer set search_path to 'public' as $fn$
begin
  -- only a reply the reporter can see counts as the first response
  if NEW.author_kind in ('staff','ai') and NEW.is_internal = false then
    update public.support_ticket
       set first_response_at = now()
     where id = NEW.ticket_id and first_response_at is null;
  end if;
  return NEW;
end $fn$;
;
