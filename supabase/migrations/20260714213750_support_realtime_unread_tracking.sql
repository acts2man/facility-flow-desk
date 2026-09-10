-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- 1) Denormalize reporter_id + ticket_number onto ticket_message (for precise realtime filtering + self-contained toasts)
alter table public.ticket_message add column if not exists reporter_id uuid;
alter table public.ticket_message add column if not exists ticket_number text;

update public.ticket_message m
   set reporter_id = t.reporter_id, ticket_number = t.ticket_number
  from public.support_ticket t
 where t.id = m.ticket_id
   and (m.reporter_id is null or m.ticket_number is null);

create or replace function public.denormalize_ticket_message()
returns trigger language plpgsql security definer set search_path to 'public' as $fn$
begin
  if NEW.reporter_id is null or NEW.ticket_number is null then
    select reporter_id, ticket_number into NEW.reporter_id, NEW.ticket_number
      from public.support_ticket where id = NEW.ticket_id;
  end if;
  return NEW;
end $fn$;

create trigger trg_ticket_message_denormalize
  before insert on public.ticket_message
  for each row execute function public.denormalize_ticket_message();

create index if not exists idx_ticket_message_reporter on public.ticket_message(reporter_id, created_at);

-- 2) Seen tracking (no audit trigger on purpose -> opening a ticket creates no audit noise)
create table if not exists public.ticket_seen (
  ticket_id    uuid not null references public.support_ticket(id) on delete cascade,
  user_id      uuid not null,
  last_seen_at timestamptz not null default now(),
  primary key (ticket_id, user_id)
);
alter table public.ticket_seen enable row level security;
create policy authenticated_all on public.ticket_seen for all to authenticated using (true) with check (true);

-- 3) Mark a ticket seen for the current user
create or replace function public.mark_ticket_seen(p_ticket_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $fn$
begin
  insert into public.ticket_seen (ticket_id, user_id, last_seen_at)
  values (p_ticket_id, auth.uid(), now())
  on conflict (ticket_id, user_id) do update set last_seen_at = now();
end $fn$;

-- 4) Unread count for the current user (their tickets with a staff/system, non-internal message they haven't seen)
create or replace function public.get_unread_support_count()
returns integer language sql security definer set search_path to 'public' as $fn$
  select count(distinct t.id)::int
    from public.support_ticket t
    join public.ticket_message m on m.ticket_id = t.id
    left join public.ticket_seen s on s.ticket_id = t.id and s.user_id = auth.uid()
   where t.reporter_id = auth.uid()
     and m.is_internal = false
     and m.author_kind in ('staff','system')
     and m.created_at > coalesce(s.last_seen_at, 'epoch'::timestamptz);
$fn$;

-- 5) Enable Realtime on ticket_message
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname='supabase_realtime' and schemaname='public' and tablename='ticket_message'
  ) then
    alter publication supabase_realtime add table public.ticket_message;
  end if;
end $$;
;
