-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- 1) Private storage bucket for support attachments
insert into storage.buckets (id, name, public, file_size_limit)
values ('support-attachments', 'support-attachments', false, 26214400)
on conflict (id) do nothing;

-- Authenticated users can read/write/delete objects in this bucket (app-layer enforcement)
drop policy if exists "support_attachments_auth_all" on storage.objects;
create policy "support_attachments_auth_all" on storage.objects
  for all to authenticated
  using (bucket_id = 'support-attachments')
  with check (bucket_id = 'support-attachments');

-- 2) Attachment tracking table (links files to a ticket and optionally a specific message)
create table if not exists public.ticket_attachment (
  id                uuid primary key default gen_random_uuid(),
  ticket_id         uuid not null references public.support_ticket(id) on delete cascade,
  ticket_message_id uuid references public.ticket_message(id) on delete cascade,
  uploaded_by       uuid,
  uploaded_by_email text,
  file_name         text not null,
  storage_path      text not null,
  content_type      text,
  size_bytes        bigint,
  created_at        timestamptz not null default now()
);
alter table public.ticket_attachment enable row level security;
create policy authenticated_all on public.ticket_attachment for all to authenticated using (true) with check (true);
create index if not exists idx_ticket_attachment_ticket on public.ticket_attachment(ticket_id);

-- 3) Archive support on tickets (reversible, orthogonal to status)
alter table public.support_ticket add column if not exists archived_at timestamptz;
alter table public.support_ticket add column if not exists archived_by uuid;

-- 4) Admin-only hard delete: removes a ticket and all its children (for test tickets)
create or replace function public.delete_support_ticket(p_ticket_id uuid)
returns text language plpgsql security definer set search_path to 'public' as $fn$
declare v_num text;
begin
  if not exists (select 1 from public.user_profile
                 where id = auth.uid() and is_active = true
                   and (is_admin = true or role in ('admin','app_manager'))) then
    raise exception 'not authorized to delete tickets';
  end if;
  select ticket_number into v_num from public.support_ticket where id = p_ticket_id;
  if v_num is null then raise exception 'ticket not found'; end if;
  delete from public.ticket_attachment where ticket_id = p_ticket_id;
  delete from public.ticket_seen       where ticket_id = p_ticket_id;
  delete from public.ticket_message    where ticket_id = p_ticket_id;
  delete from public.support_ticket    where id = p_ticket_id;
  return v_num;
end $fn$;
revoke all on function public.delete_support_ticket(uuid) from public;
grant execute on function public.delete_support_ticket(uuid) to authenticated;
;
