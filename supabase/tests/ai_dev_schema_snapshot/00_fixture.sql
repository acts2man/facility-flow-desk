-- Synthetic objects only. No resident, staff or billing data of any kind.
create role anon;
create role authenticated;
create role service_role;

create table public.widget (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  amount numeric(12,2),
  owner_email text
);
alter table public.widget enable row level security;

-- an OPEN policy, the shape that matters (112 of 246 live policies are like this)
create policy widget_all on public.widget for all to authenticated using (true) with check (true);

-- a policy whose predicate carries a literal that must not survive into a file
create policy widget_owner on public.widget for select to authenticated
  using (owner_email = 'troy@example-not-real.test');

create table public.gadget (id int primary key, note text);

-- a function whose BODY contains something secret-shaped: it must never appear
create function public.gadget_secret_body() returns text
language sql security definer as $$ select 'cron_token_ABCDEF0123456789'::text $$;

create function public.gadget_touch() returns trigger language plpgsql as $$
begin return NEW; end $$;
create trigger gadget_touch_trg before insert or update on public.gadget
  for each row execute function public.gadget_touch();

create view public.widget_view with (security_invoker = true) as select id, label from public.widget;
create view public.widget_view_owner as select id, label from public.widget;

-- a stand-in for cron.job: the command carries a token, like the real one does
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text, schedule text, active boolean, command text);
insert into cron.job (jobname, schedule, active, command) values
  ('widget-daily', '0 14 * * *', true,
   $$select net.http_post(url:='https://x.supabase.co/functions/v1/widget-sweep', body:='{"cron_token":"SUPERSECRET_TOKEN_VALUE"}')$$),
  ('gadget-sql', '*/5 * * * *', false, $$select public.gadget_touch()$$);
