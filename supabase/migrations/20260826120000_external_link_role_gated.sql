-- External Links (/links) — role-gated directory of the outside documents that
-- still live in Google Sheets, so they stop being passed around by URL.
--
-- The gate is RLS, not the UI: /links itself is open to every authenticated
-- role (like /tasks, /support and /team-hub), and the database decides which
-- rows that seat is allowed to read.
--
-- Read  : caller's functional role ∈ allowed_roles (and the link is active),
--         OR the caller is executive_director / app_manager (the exec tier,
--         which also sees deactivated links so it can re-activate them).
-- Write : executive_director / app_manager only.
--
-- The functional role is resolved exactly the way the existing RLS gates in
-- this database resolve it (_can_read_audit_log / _can_access_ssn): join
-- user_profile -> functional_assignment on email and normalize_role() the
-- assigned_role, so the legacy care_home_* spellings fold the same way the app
-- folds them client-side.

-- 1) Table ---------------------------------------------------------------------
create table if not exists public.external_link (
  id            uuid primary key default gen_random_uuid(),
  title         text not null,
  url           text not null,
  description   text,
  category      text,
  allowed_roles text[] not null default '{}',
  is_active     boolean not null default true,
  created_by    uuid references public.user_profile(id),
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);

-- 2) Indexes -------------------------------------------------------------------
create index if not exists idx_external_link_category on public.external_link using btree (category);
create index if not exists idx_external_link_active   on public.external_link using btree (is_active);
-- allowed_roles is matched with `= any(...)`; GIN keeps that cheap as the table grows.
create index if not exists idx_external_link_roles    on public.external_link using gin (allowed_roles);

-- 3) updated_at ----------------------------------------------------------------
drop trigger if exists external_link_set_updated_at on public.external_link;
create trigger external_link_set_updated_at
  before update on public.external_link
  for each row execute function public.set_updated_at();

-- 4) RLS + grants --------------------------------------------------------------
alter table public.external_link enable row level security;

revoke all on public.external_link from anon, authenticated;
grant select, insert, update, delete on public.external_link to authenticated;

-- 5) Role-resolution helper ----------------------------------------------------
-- Same join + normalize_role() shape as _can_read_audit_log()/_can_access_ssn(),
-- but returns the role instead of a boolean so the per-row SELECT policy below
-- can test it against each row's allowed_roles. STABLE + zero-arg, so Postgres
-- resolves it once per statement rather than once per row.
create or replace function public._current_functional_role()
 returns text
 language sql
 stable
as $function$
  select normalize_role(fa.assigned_role)
    from user_profile up
    join functional_assignment fa on fa.user_email = up.email
   where up.id = auth.uid()
   limit 1;
$function$;

-- Write gate: the exec tier. Deliberately does NOT include platform
-- `user_profile.role = 'admin'` — the brief scopes management of this table to
-- the two functional seats named here.
create or replace function public._can_manage_external_link()
 returns boolean
 language sql
 stable
as $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and normalize_role(fa.assigned_role) in ('executive_director','app_manager')
  );
$function$;

-- 6) Policies ------------------------------------------------------------------
drop policy if exists external_link_select on public.external_link;
create policy external_link_select on public.external_link
  for select to authenticated
  using (
    public._can_manage_external_link()
    or (is_active and public._current_functional_role() = any (allowed_roles))
  );

drop policy if exists external_link_insert on public.external_link;
create policy external_link_insert on public.external_link
  for insert to authenticated
  with check (public._can_manage_external_link());

drop policy if exists external_link_update on public.external_link;
create policy external_link_update on public.external_link
  for update to authenticated
  using (public._can_manage_external_link())
  with check (public._can_manage_external_link());

drop policy if exists external_link_delete on public.external_link;
create policy external_link_delete on public.external_link
  for delete to authenticated
  using (public._can_manage_external_link());

-- 7) PostgREST schema cache ----------------------------------------------------
notify pgrst, 'reload schema';
