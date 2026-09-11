-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- BEFORE UPDATE: auto-stamp resolved_at / closed_at on status transitions
create or replace function public.support_ticket_stamp_lifecycle()
returns trigger language plpgsql security definer set search_path to 'public' as $fn$
begin
  if NEW.status is distinct from OLD.status then
    if NEW.status = 'resolved' and NEW.resolved_at is null then NEW.resolved_at := now(); end if;
    if NEW.status = 'closed'   and NEW.closed_at   is null then NEW.closed_at   := now(); end if;
  end if;
  return NEW;
end $fn$;

create trigger trg_support_ticket_lifecycle
  before update on public.support_ticket
  for each row execute function public.support_ticket_stamp_lifecycle();

-- AFTER UPDATE: drop a system status_change line into the visible thread
create or replace function public.support_ticket_log_status_change()
returns trigger language plpgsql security definer set search_path to 'public' as $fn$
begin
  if NEW.status is distinct from OLD.status then
    insert into public.ticket_message (ticket_id, author_kind, kind, body, metadata, is_internal)
    values (NEW.id, 'system', 'status_change',
            'Status changed: ' || OLD.status || ' → ' || NEW.status,
            jsonb_build_object('from', OLD.status, 'to', NEW.status), false);
  end if;
  return NEW;
end $fn$;

create trigger trg_support_ticket_status_change
  after update on public.support_ticket
  for each row execute function public.support_ticket_log_status_change();

-- AFTER INSERT on message: stamp first_response_at on first staff/AI reply
create or replace function public.stamp_first_response()
returns trigger language plpgsql security definer set search_path to 'public' as $fn$
begin
  if NEW.author_kind in ('staff','ai') then
    update public.support_ticket
       set first_response_at = now()
     where id = NEW.ticket_id and first_response_at is null;
  end if;
  return NEW;
end $fn$;

create trigger trg_ticket_message_first_response
  after insert on public.ticket_message
  for each row execute function public.stamp_first_response();
;
