-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- Default support admin = Troy (used when a ticket is unassigned)
insert into public.app_config (key, value) values
  ('support_default_admin_id', '41e48971-5109-4b7f-b81c-02177f6cf06a')
  on conflict (key) do update set value = excluded.value;
insert into public.app_config (key, value) values
  ('support_default_admin_email', 'troy@reputationguardians.net')
  on conflict (key) do update set value = excluded.value;

-- route_to on each message = who should be notified (assigned admin, or default when unassigned)
alter table public.ticket_message add column if not exists route_to uuid;

-- Extend the denormalize trigger to also stamp route_to at insert time
create or replace function public.denormalize_ticket_message()
returns trigger language plpgsql security definer set search_path to 'public' as $fn$
declare v_assigned uuid; v_default uuid;
begin
  if NEW.reporter_id is null or NEW.ticket_number is null or NEW.route_to is null then
    select reporter_id, ticket_number, assigned_to
      into NEW.reporter_id, NEW.ticket_number, v_assigned
      from public.support_ticket where id = NEW.ticket_id;
    select value::uuid into v_default from public.app_config where key = 'support_default_admin_id';
    NEW.route_to := coalesce(NEW.route_to, v_assigned, v_default);
  end if;
  return NEW;
end $fn$;

-- Backfill route_to on existing messages
update public.ticket_message m
   set route_to = coalesce(t.assigned_to, (select value::uuid from public.app_config where key='support_default_admin_id'))
  from public.support_ticket t
 where t.id = m.ticket_id and m.route_to is null;

create index if not exists idx_ticket_message_route_to on public.ticket_message(route_to, created_at);

-- Admin unread: tickets routed to me (assigned to me, or unassigned + I'm the default) with an unseen reporter reply
create or replace function public.get_admin_unread_support_count()
returns integer language sql security definer set search_path to 'public' as $fn$
  select count(distinct t.id)::int
    from public.support_ticket t
    join public.ticket_message m on m.ticket_id = t.id
    left join public.ticket_seen s on s.ticket_id = t.id and s.user_id = auth.uid()
   where m.author_kind = 'user' and m.is_internal = false
     and t.archived_at is null
     and m.created_at > coalesce(s.last_seen_at, 'epoch'::timestamptz)
     and ( t.assigned_to = auth.uid()
        or (t.assigned_to is null and auth.uid() = (select value::uuid from public.app_config where key='support_default_admin_id')) );
$fn$;

grant execute on function public.get_admin_unread_support_count() to authenticated;
;
