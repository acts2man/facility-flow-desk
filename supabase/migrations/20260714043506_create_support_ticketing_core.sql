-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- Human-readable ticket numbers (TKT-01000, TKT-01001, ...)
create sequence if not exists public.support_ticket_seq start 1000;

-- ============ support_ticket ============
create table public.support_ticket (
  id                 uuid primary key default gen_random_uuid(),
  ticket_number      text unique,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  reporter_id        uuid references public.user_profile(id),
  reporter_email     text,
  reporter_name      text,
  category           text not null default 'other',
  subject            text not null,
  description        text,
  status             text not null default 'open'
                       check (status in ('open','in_progress','waiting_on_user','escalated','resolved','closed')),
  priority           text not null default 'normal'
                       check (priority in ('low','normal','high','urgent')),
  assigned_to        uuid references public.user_profile(id),
  ai_handled         boolean not null default false,
  ai_resolved        boolean not null default false,
  ai_diagnosis       jsonb,
  page_context       jsonb,
  environment        jsonb,
  resident_id        text,
  entity_type        text,
  entity_id          text,
  first_response_at  timestamptz,
  resolved_at        timestamptz,
  resolution_summary text,
  closed_at          timestamptz
);

-- ============ ticket_message (the visible thread) ============
create table public.ticket_message (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  ticket_id    uuid not null references public.support_ticket(id) on delete cascade,
  author_kind  text not null default 'user'
                 check (author_kind in ('user','ai','staff','system')),
  author_id    uuid references public.user_profile(id),
  author_email text,
  author_name  text,
  kind         text not null default 'message'
                 check (kind in ('message','status_change','diagnosis','internal_note','escalation','resolution','ai_suggestion')),
  body         text,
  metadata     jsonb,
  is_internal  boolean not null default false
);

-- ============ ticket number generator ============
create or replace function public.assign_ticket_number()
returns trigger language plpgsql as $fn$
begin
  if NEW.ticket_number is null then
    NEW.ticket_number := 'TKT-' || lpad(nextval('public.support_ticket_seq')::text, 5, '0');
  end if;
  return NEW;
end;
$fn$;

-- ============ triggers ============
create trigger trg_support_ticket_number
  before insert on public.support_ticket
  for each row execute function public.assign_ticket_number();

create trigger trg_support_ticket_updated
  before update on public.support_ticket
  for each row execute function public.set_updated_at();

create trigger trg_support_ticket_audit
  after insert or update or delete on public.support_ticket
  for each row execute function public.record_audit_event();

create trigger trg_ticket_message_audit
  after insert or update or delete on public.ticket_message
  for each row execute function public.record_audit_event();

-- ============ indexes ============
create index idx_support_ticket_status   on public.support_ticket(status);
create index idx_support_ticket_assigned on public.support_ticket(assigned_to);
create index idx_support_ticket_reporter on public.support_ticket(reporter_id);
create index idx_support_ticket_created  on public.support_ticket(created_at desc);
create index idx_ticket_message_ticket   on public.ticket_message(ticket_id, created_at);

-- ============ RLS (match house pattern: authenticated_all) ============
alter table public.support_ticket enable row level security;
alter table public.ticket_message enable row level security;

create policy authenticated_all on public.support_ticket
  for all to authenticated using (true) with check (true);

create policy authenticated_all on public.ticket_message
  for all to authenticated using (true) with check (true);
;
