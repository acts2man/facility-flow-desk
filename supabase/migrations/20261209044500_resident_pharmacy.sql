-- Pharmacy tracking on the MAR tab.
--
-- WHAT THIS ADDS
--   1. public.pharmacy: the shared list of pharmacies (name, address, phone, fax, email). Five rows are seeded with the
--      contact columns EMPTY (the data is not in yet): Kaiser, VA, Waterfront Pharmacy, Galt Pharmacy, Folsom Pharmacy.
--   2. Five-plus-one nullable columns on public.resident: pharmacy_id (FK to pharmacy) for a listed pharmacy, and
--      pharmacy_other_name / _address / _phone / _fax / _email for a write-in "Other" pharmacy.
--   3. public.can_manage_sensitive_resident_data(): the SQL twin of canManageSensitiveResidentData() in
--      src/lib/permissions.js (the rule that already decides who may edit and delete medications). It is the write gate
--      for public.pharmacy.
--
-- WHO CAN READ / WRITE public.pharmacy (CLAUDE.md 0B)
--   Read:   every signed-in login (a shared lookup list of business contact details; the MAR tab of any resident a login
--           can open shows its pharmacy). Listed in .github/open-table-exceptions.txt for that reason.
--   Insert / update: only logins that pass public.can_manage_sensitive_resident_data(): primary functional role
--           app_manager, it_department, executive_director, office_manager, compliance_manager, home_admin,
--           home_director or resident_services_coordinator, or an active platform admin with no functional role.
--   Delete: nobody. No delete policy and no delete grant; retire a pharmacy with is_active = false.
--   anon / PUBLIC: no privilege at all. TRUNCATE, REFERENCES and TRIGGER are revoked from authenticated.
--
-- WHAT IS NOT CHANGED
--   public.resident keeps its existing policies (authenticated_all and resident_overseer_home_lock). The new columns are
--   therefore writable by whoever can already write a resident row, exactly like every other resident column; the MAR
--   screen only offers the picker to the seats named above. No existing resident row is rewritten (new columns are
--   nullable with no default). No medication, billing, task, MAR-check or overseer object is touched.
--
-- Rollback: supabase/rollbacks/20261209044500_rollback_resident_pharmacy.sql

-- ───────────────────────── the write gate ─────────────────────────
-- Same rule as canManageSensitiveResidentData(): PRIMARY functional role only (additional_roles never widen it), plus the
-- platform-admin fallback for a login that has no functional role at all. Reads the real auth.uid().
create or replace function public.can_manage_sensitive_resident_data()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and (
        fa.assigned_role = any (array[
          'app_manager', 'it_department', 'executive_director', 'office_manager',
          'compliance_manager', 'home_admin', 'home_director', 'resident_services_coordinator'
        ])
        or (coalesce(fa.assigned_role, '') = '' and up.role = 'admin')
      )
  );
$$;

revoke all on function public.can_manage_sensitive_resident_data() from public, anon;
grant execute on function public.can_manage_sensitive_resident_data() to authenticated, service_role;

comment on function public.can_manage_sensitive_resident_data() is
  'SQL twin of canManageSensitiveResidentData() (src/lib/permissions.js): who may edit sensitive resident data such as medications and the pharmacy list. Primary functional role only; platform admin only when the login has no functional role.';

-- ───────────────────────── the shared pharmacy list ─────────────────────────
create table if not exists public.pharmacy (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  address     text,
  phone       text,
  fax         text,
  email       text,
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint pharmacy_name_not_blank check (btrim(name) <> ''),
  -- "Other" is the write-in choice on the MAR tab, so a real pharmacy can never be called that.
  constraint pharmacy_name_not_other check (lower(btrim(name)) <> 'other'),
  constraint pharmacy_text_length check (
    char_length(name) <= 200
    and coalesce(char_length(address), 0) <= 500
    and coalesce(char_length(phone), 0) <= 100
    and coalesce(char_length(fax), 0) <= 100
    and coalesce(char_length(email), 0) <= 320
  )
);

-- Unique by name, ignoring case and surrounding spaces.
create unique index if not exists pharmacy_name_unique on public.pharmacy (lower(btrim(name)));

drop trigger if exists trg_pharmacy_updated on public.pharmacy;
create trigger trg_pharmacy_updated
  before update on public.pharmacy
  for each row execute function public.set_updated_at();

comment on table public.pharmacy is
  'Shared list of pharmacies a resident can use (MAR tab). Everyone signed in reads; only can_manage_sensitive_resident_data() writes. No delete: set is_active = false.';

-- Secure by default (CLAUDE.md 0B rule 1)
alter table public.pharmacy enable row level security;

revoke all on public.pharmacy from public, anon;
revoke all on public.pharmacy from authenticated;
grant select, insert, update on public.pharmacy to authenticated;
grant select, insert, update, delete on public.pharmacy to service_role;

drop policy if exists pharmacy_select_authenticated on public.pharmacy;
create policy pharmacy_select_authenticated on public.pharmacy
  for select to authenticated
  using (true);

drop policy if exists pharmacy_insert_editor on public.pharmacy;
create policy pharmacy_insert_editor on public.pharmacy
  for insert to authenticated
  with check ((select public.can_manage_sensitive_resident_data()));

drop policy if exists pharmacy_update_editor on public.pharmacy;
create policy pharmacy_update_editor on public.pharmacy
  for update to authenticated
  using ((select public.can_manage_sensitive_resident_data()))
  with check ((select public.can_manage_sensitive_resident_data()));

-- Seed: exactly these five, contact columns empty. Re-running changes nothing (and never overwrites a typed-in address).
insert into public.pharmacy (name, sort_order) values
  ('Kaiser', 10),
  ('VA', 20),
  ('Waterfront Pharmacy', 30),
  ('Galt Pharmacy', 40),
  ('Folsom Pharmacy', 50)
on conflict do nothing;

-- ───────────────────────── resident columns ─────────────────────────
alter table public.resident add column if not exists pharmacy_id            uuid references public.pharmacy (id);
alter table public.resident add column if not exists pharmacy_other_name    text;
alter table public.resident add column if not exists pharmacy_other_address text;
alter table public.resident add column if not exists pharmacy_other_phone   text;
alter table public.resident add column if not exists pharmacy_other_fax     text;
alter table public.resident add column if not exists pharmacy_other_email   text;

create index if not exists resident_pharmacy_id_idx on public.resident (pharmacy_id) where pharmacy_id is not null;

-- A resident uses a listed pharmacy OR a write-in one, never both: the write-in name (and its four contact boxes) may only
-- be filled while no pharmacy_id is set. A filled name must not be blank.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'resident_pharmacy_other_only_without_pharmacy'
                   and conrelid = 'public.resident'::regclass) then
    alter table public.resident add constraint resident_pharmacy_other_only_without_pharmacy check (
      pharmacy_id is null
      or (pharmacy_other_name is null
          and pharmacy_other_address is null
          and pharmacy_other_phone is null
          and pharmacy_other_fax is null
          and pharmacy_other_email is null)
    );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'resident_pharmacy_other_name_not_blank'
                   and conrelid = 'public.resident'::regclass) then
    alter table public.resident add constraint resident_pharmacy_other_name_not_blank check (
      pharmacy_other_name is null or btrim(pharmacy_other_name) <> ''
    );
  end if;
end
$$;

comment on column public.resident.pharmacy_id is 'Listed pharmacy this resident uses (public.pharmacy). NULL with pharmacy_other_name set = a write-in "Other" pharmacy; both NULL = not recorded.';
comment on column public.resident.pharmacy_other_name is 'Write-in pharmacy name for "Other". Only filled while pharmacy_id is NULL.';
