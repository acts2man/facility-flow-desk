# Schema — Supabase migration

This is the exact shape the client code expects. Names and column types are load-bearing; the client won't work if you rename them.

## Enums

```sql
create type support_ticket_status   as enum ('open','in_progress','waiting_on_user','escalated','resolved','closed');
create type support_ticket_priority as enum ('low','normal','high','urgent');
create type ticket_author_kind      as enum ('user','staff','ai','system');
create type ticket_message_kind     as enum ('message','internal_note','status_change','system');
```

## Tables

### `support_ticket`

```sql
create table public.support_ticket (
  id uuid primary key default gen_random_uuid(),
  ticket_number text unique,                           -- assigned by trigger, e.g. SUP-0001
  reporter_id uuid references auth.users(id) on delete set null,
  reporter_email text,
  reporter_name text,
  category text,                                       -- free-form; matches TICKET_CATEGORIES slugs
  subject text not null,
  description text,
  priority support_ticket_priority not null default 'normal',
  status   support_ticket_status   not null default 'open',
  assigned_to uuid references auth.users(id) on delete set null,
  resolution_summary text,
  ai_diagnosis jsonb,                                  -- shape in references/ai-triage.md
  ai_handled boolean not null default false,
  environment jsonb,                                   -- captureEnvironment() from supportApi.js
  page_context jsonb,                                  -- capturePageContext()
  archived_at timestamptz,
  archived_by uuid references auth.users(id) on delete set null,
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at   timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.support_ticket (reporter_id, updated_at desc);
create index on public.support_ticket (status, priority, updated_at desc);
```

### `ticket_message`

```sql
create table public.ticket_message (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_ticket(id) on delete cascade,
  author_kind  ticket_author_kind  not null,
  author_id    uuid references auth.users(id) on delete set null,
  author_email text,
  author_name  text,
  kind         ticket_message_kind not null default 'message',
  body         text,
  is_internal  boolean not null default false,          -- staff-only when true
  -- Convenience columns populated by trigger from support_ticket, so
  -- realtime filters (filter=reporter_id=eq.X) work on ticket_message directly.
  reporter_id  uuid,
  ticket_number text,
  created_at   timestamptz not null default now()
);
create index on public.ticket_message (ticket_id, created_at);
create index on public.ticket_message (reporter_id);
```

### `ticket_attachment`

```sql
create table public.ticket_attachment (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_ticket(id) on delete cascade,
  ticket_message_id uuid references public.ticket_message(id) on delete set null,
  uploaded_by uuid references auth.users(id) on delete set null,
  uploaded_by_email text,
  file_name text not null,
  storage_path text not null,        -- "<ticket_id>/<uuid>_<safe_name>"
  content_type text,
  size_bytes bigint,
  created_at timestamptz not null default now()
);
create index on public.ticket_attachment (ticket_id, created_at);
```

### `ticket_seen`

Per-user read state — powers the unread badges. One row per (ticket, user).

```sql
create table public.ticket_seen (
  ticket_id uuid not null references public.support_ticket(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  primary key (ticket_id, user_id)
);
```

## GRANTs (required — PostgREST won't reach these without them)

```sql
grant select, insert, update on public.support_ticket    to authenticated;
grant select, insert         on public.ticket_message    to authenticated;
grant select, insert         on public.ticket_attachment to authenticated;
grant select, insert, update, delete on public.ticket_seen to authenticated;
grant all on public.support_ticket, public.ticket_message,
           public.ticket_attachment, public.ticket_seen to service_role;
```

## Triggers (client relies on these)

1. **`support_ticket.ticket_number`** — before insert, assign `SUP-<zero-padded seq>` from a dedicated sequence.
2. **`support_ticket.updated_at`** — before update, set to `now()`.
3. **Status-change auto-message** — after `update of status` on `support_ticket`: insert a `ticket_message` row with `author_kind='system'`, `kind='status_change'`, `body='Status changed to <label>'`, `is_internal=false`.
4. **Lifecycle stamps** — after `update of status`: set `resolved_at=now()` when new status is `resolved` (and it was null), same for `closed_at` on `closed`. `first_response_at` = the `created_at` of the first `author_kind='staff' AND is_internal=false` message.
5. **`ticket_message` denormalize** — before insert, copy `reporter_id` and `ticket_number` from the parent `support_ticket`. Also bump the parent's `updated_at` after insert (so the queue re-sorts).

## RLS

```sql
alter table public.support_ticket    enable row level security;
alter table public.ticket_message    enable row level security;
alter table public.ticket_attachment enable row level security;
alter table public.ticket_seen       enable row level security;

-- helper: is the current user an app admin?
create or replace function public.is_support_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.user_profile
    where id = auth.uid() and (role = 'admin' or functional_role = 'app_manager' or is_admin = true)
  )
$$;
grant execute on function public.is_support_admin() to authenticated;

-- support_ticket
create policy ticket_reporter_read on public.support_ticket for select to authenticated
  using (reporter_id = auth.uid() or public.is_support_admin());
create policy ticket_reporter_insert on public.support_ticket for insert to authenticated
  with check (reporter_id = auth.uid());
create policy ticket_admin_update on public.support_ticket for update to authenticated
  using (public.is_support_admin()) with check (public.is_support_admin());

-- ticket_message: reporter sees non-internal on their own tickets; admin sees all.
create policy tm_read on public.ticket_message for select to authenticated
  using (
    public.is_support_admin()
    or (is_internal = false and exists (
      select 1 from public.support_ticket t
      where t.id = ticket_message.ticket_id and t.reporter_id = auth.uid()
    ))
  );
create policy tm_reporter_insert on public.ticket_message for insert to authenticated
  with check (
    author_kind = 'user' and is_internal = false and author_id = auth.uid()
    and exists (select 1 from public.support_ticket t where t.id = ticket_id and t.reporter_id = auth.uid())
  );
create policy tm_admin_insert on public.ticket_message for insert to authenticated
  with check (public.is_support_admin() and author_kind in ('staff','system'));

-- ticket_attachment: same visibility gate as its parent message/ticket.
create policy ta_read on public.ticket_attachment for select to authenticated
  using (
    public.is_support_admin()
    or exists (
      select 1 from public.support_ticket t
      where t.id = ticket_attachment.ticket_id and t.reporter_id = auth.uid()
    )
  );
create policy ta_insert on public.ticket_attachment for insert to authenticated
  with check (
    uploaded_by = auth.uid()
    and (
      public.is_support_admin()
      or exists (select 1 from public.support_ticket t where t.id = ticket_id and t.reporter_id = auth.uid())
    )
  );

-- ticket_seen: users only touch their own row.
create policy ts_self on public.ticket_seen for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
```

## RPCs (called from the client)

```sql
-- Reporter-unread badge.
create or replace function public.get_unread_support_count() returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.support_ticket t
  where t.reporter_id = auth.uid()
    and exists (
      select 1 from public.ticket_message m
      where m.ticket_id = t.id
        and m.is_internal = false
        and m.author_kind in ('staff','system')
        and m.created_at > coalesce(
          (select last_seen_at from public.ticket_seen s where s.ticket_id = t.id and s.user_id = auth.uid()),
          'epoch'::timestamptz
        )
    );
$$;
grant execute on function public.get_unread_support_count() to authenticated;

-- Admin-unread badge (mirror; filters differ).
create or replace function public.get_unread_support_admin_count() returns integer
language sql stable security definer set search_path = public as $$
  select case when public.is_support_admin() then (
    select count(*)::int from public.support_ticket t
    where t.archived_at is null
      and exists (
        select 1 from public.ticket_message m
        where m.ticket_id = t.id
          and m.author_kind = 'user'
          and m.created_at > coalesce(
            (select last_seen_at from public.ticket_seen s where s.ticket_id = t.id and s.user_id = auth.uid()),
            'epoch'::timestamptz
          )
      )
  ) else 0 end;
$$;
grant execute on function public.get_unread_support_admin_count() to authenticated;

-- Mark a ticket seen (upsert).
create or replace function public.mark_ticket_seen(p_ticket_id uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.ticket_seen (ticket_id, user_id, last_seen_at)
  values (p_ticket_id, auth.uid(), now())
  on conflict (ticket_id, user_id) do update set last_seen_at = excluded.last_seen_at;
$$;
grant execute on function public.mark_ticket_seen(uuid) to authenticated;

-- Hard delete a ticket (admin only). Returns the ticket_number for toasts.
create or replace function public.delete_support_ticket(p_ticket_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_number text;
begin
  if not public.is_support_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select ticket_number into v_number from public.support_ticket where id = p_ticket_id;
  delete from public.support_ticket where id = p_ticket_id;  -- cascades to messages/attachments/seen
  return v_number;
end $$;
grant execute on function public.delete_support_ticket(uuid) to authenticated;
```

## Storage bucket

```sql
insert into storage.buckets (id, name, public, file_size_limit)
values ('support-attachments','support-attachments', false, 26214400)   -- 25 MB
on conflict (id) do nothing;

-- Read: reporter (via ticket) or admin. Object path is "<ticket_id>/...".
create policy "support attachments read" on storage.objects for select to authenticated
using (
  bucket_id = 'support-attachments'
  and (
    public.is_support_admin()
    or exists (
      select 1 from public.support_ticket t
      where t.id::text = split_part(name, '/', 1) and t.reporter_id = auth.uid()
    )
  )
);

-- Insert: same rule.
create policy "support attachments insert" on storage.objects for insert to authenticated
with check (
  bucket_id = 'support-attachments'
  and (
    public.is_support_admin()
    or exists (
      select 1 from public.support_ticket t
      where t.id::text = split_part(name, '/', 1) and t.reporter_id = auth.uid()
    )
  )
);

-- Delete: admin only (deleteTicket cleanup path).
create policy "support attachments delete" on storage.objects for delete to authenticated
using (bucket_id = 'support-attachments' and public.is_support_admin());
```

## Realtime

Enable postgres_changes on `public.ticket_message` (both providers subscribe with filters — reporter filters `reporter_id=eq.<uid>`, admin filters `author_kind=eq.user`, detail view filters `ticket_id=eq.<id>`).

```sql
alter publication supabase_realtime add table public.ticket_message;
```