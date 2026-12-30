-- Columns and helpers the live tables have that the W-9 link fixture leaves out.
alter table public.staff add column if not exists status text default 'active';
alter table public.vendor add column if not exists is_active boolean default true;
alter table public.user_profile add column if not exists first_name text;
alter table public.user_profile add column if not exists last_name text;
alter table public.user_profile add column if not exists acct boolean default false;
-- Stand-in for the live account-administrator gate (active login + platform admin or app_manager).
create or replace function public.can_administer_user_accounts() returns boolean language sql stable as
  $$ select coalesce((select acct and is_active from public.user_profile where id = auth.uid()), false) $$;
