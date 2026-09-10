-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

-- Log of every query the AI runs (the "exactly what it looked at" trail)
create table if not exists public.ai_query_log (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  source      text,            -- 'assistant' | 'triage' | 'scanner'
  ticket_id   uuid,
  actor       text,            -- initiator (reporter email, or 'system')
  query       text not null,
  row_count   int,
  duration_ms int,
  error       text
);
alter table public.ai_query_log enable row level security;
create policy authenticated_all on public.ai_query_log for all to authenticated using (true) with check (true);
create index if not exists idx_ai_query_log_created on public.ai_query_log(created_at desc);

-- Broad READ-ONLY query tool.
-- SECURITY DEFINER (owner = postgres) -> bypasses RLS so the AI can see all data.
-- transaction_read_only = on -> Postgres itself rejects any write, DDL, or data-modifying CTE.
-- Single-statement, SELECT/WITH-only, hard row cap + statement timeout.
create or replace function public.ai_readonly_query(query text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  q text := btrim(query);
  lower_q text;
  result jsonb;
begin
  if right(q, 1) = ';' then q := btrim(left(q, length(q) - 1)); end if;
  lower_q := lower(q);
  if left(lower_q, 6) <> 'select' and left(lower_q, 4) <> 'with' then
    raise exception 'ai_readonly_query: only SELECT/WITH queries are allowed';
  end if;
  if position(';' in q) > 0 then
    raise exception 'ai_readonly_query: multiple statements are not allowed';
  end if;
  set local transaction_read_only = on;   -- hard read-only guarantee
  set local statement_timeout = '8s';
  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) sub limit 1000) t', q
  ) into result;
  return result;
end
$fn$;

revoke all on function public.ai_readonly_query(text) from public;
grant execute on function public.ai_readonly_query(text) to service_role;
;
