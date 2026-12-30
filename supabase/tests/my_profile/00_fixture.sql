-- Columns and helpers the live tables have that the W-9 link fixture leaves out.
alter table public.staff add column if not exists status text default 'active';
alter table public.vendor add column if not exists is_active boolean default true;
alter table public.user_profile add column if not exists first_name text;
alter table public.user_profile add column if not exists last_name text;
alter table public.user_profile add column if not exists acct boolean default false;
-- Stand-in for the live account-administrator gate (active login + platform admin or app_manager).
create or replace function public.can_administer_user_accounts() returns boolean language sql stable as
  $$ select coalesce((select acct and is_active from public.user_profile where id = auth.uid()), false) $$;
-- system_alert stand-in (the columns My Profile writes, and the live open-key index).
create table if not exists public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text,
  alert_domain text, severity text, assigned_role text, notify_roles text[], context_key text, title text,
  description text, action_url text, source_entity_type text, source_entity_id text, triggered_at timestamptz,
  triggered_by_action text, promotable boolean, resolved_at timestamptz, created_at timestamptz default now(),
  updated_at timestamptz default now());
create unique index if not exists system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;
