-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

create table public.ai_knowledge (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  title       text not null,
  category    text,
  content     text not null,
  is_active   boolean not null default true,
  sort_order  int not null default 100
);

create index idx_ai_knowledge_active on public.ai_knowledge(is_active, sort_order);

create trigger trg_ai_knowledge_updated
  before update on public.ai_knowledge
  for each row execute function public.set_updated_at();

create trigger trg_ai_knowledge_audit
  after insert or update or delete on public.ai_knowledge
  for each row execute function public.record_audit_event();

alter table public.ai_knowledge enable row level security;
create policy authenticated_all on public.ai_knowledge
  for all to authenticated using (true) with check (true);
;
