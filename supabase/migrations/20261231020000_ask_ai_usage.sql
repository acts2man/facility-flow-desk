-- Ask AI usage: counts and estimated cost per question. Never stores the question or the answer.
create table if not exists public.ask_ai_usage (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  model text not null,
  turns int not null default 0,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_read_tokens int not null default 0,
  cache_write_tokens int not null default 0,
  est_cost_usd numeric(12,6),
  proposed_action boolean not null default false
);
alter table public.ask_ai_usage enable row level security;
revoke all on public.ask_ai_usage from public, anon, authenticated;
grant select, insert on public.ask_ai_usage to service_role;

create or replace function public.ask_ai_usage_summary(p_days int default 30)
returns table (day date, questions bigint, actions_proposed bigint, est_cost_usd numeric)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and public.normalize_role(fa.assigned_role) in ('executive_director','app_manager')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
  select (u.created_at at time zone 'America/Los_Angeles')::date, count(*),
         count(*) filter (where u.proposed_action), coalesce(sum(u.est_cost_usd), 0)
  from public.ask_ai_usage u
  where u.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
  group by 1 order by 1 desc;
end $$;
revoke all on function public.ask_ai_usage_summary(int) from public, anon;
grant execute on function public.ask_ai_usage_summary(int) to authenticated;
