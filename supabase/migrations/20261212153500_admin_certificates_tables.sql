-- ─────────────────────────────────────────────────────────────────────────────
-- Administrator Certificates (CCLD RCFE) - PART 1 OF 3: DATABASE ONLY.
--
-- Tables that will power a new "Administrator Certificates" tab under Workforce. No screen, no edge function, no cron job
-- and no data import is part of this file. It writes no person's name or login id.
--
-- MODEL
--   * A certificate belongs to a PERSON (admin_cert_person). The person can be a staff row, a login only, or just a name
--     (an applicant), so staff_id and user_profile_id are both nullable and legal_name is the only required identity.
--   * legal_name is what prints on legal documents and the check memo; display_name / aka_names are the everyday names.
--   * One person can cover many homes: admin_cert_home links a certificate to facilities.
--   * facility gets two NEW nullable columns (who is the administrator on record, since when). They are left BLANK. The old
--     administrator_name / administrator_contact text columns are not touched.
--   * NO portal passwords are stored anywhere in these tables.
--
-- ACCESS (CLAUDE.md section 0B, secure by default)
--   Every new table has row security ON, anon and PUBLIC have nothing, TRUNCATE / REFERENCES / TRIGGER are revoked from
--   authenticated, and there is one policy per command. Every policy is limited to public.is_admin_cert_access():
--   an active login whose PRIMARY functional role is executive_director, app_manager, office_manager, compliance_manager or
--   home_director. That is the same five-role set, built the same way (user_profile joined to functional_assignment on the
--   lower-cased email, primary role only), as the existing public.is_facility_licensing_access(). It is a SEPARATE function
--   on purpose, like is_licensing_access() / is_facility_licensing_access() / is_exec_projects_access(): widening or
--   narrowing licensing must never silently move who can read a person's date of birth here. The proof compares the two
--   functions for every active login.
--   The open `authenticated_all` policy that facility carries is NOT copied. No other login can read or write these tables.
--
-- WHAT EACH ROLE CAN DO (the five seats above; everyone else gets nothing)
--   admin_cert_person, admin_certificate  select, insert, update. No delete grant: a person is deactivated (active = false)
--                                         and a certificate moves through its stage, never removed.
--   admin_cert_home, admin_cert_session,
--   admin_cert_packet_item                select, insert, update, delete (links, bookings and checklist rows are removable).
--   admin_cert_update                     select, insert only. Append-only dated log; created_by / created_at are stamped by
--                                         the database and a client-supplied value is overwritten.
--   admin_cert_settings                   select, update. One row (id = 1) holding the adjustable numbers; no insert / delete.
--
-- NOTE (open question for the owner, not decided here): admin_cert_person.notes_leadership is readable by all five seats,
-- because row security cannot hide one column. If "leadership" must mean only executive_director / app_manager, that needs a
-- column privilege or a separate table in a later part.
--
-- Version stamp is later than the live ledger max when written (20261212121000). Re-check the ledger right before merging
-- (CLAUDE.md section 0A rule 3). Pinned by src/lib/__tests__/adminCertificatesSchema.test.js.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Access gate ───────────────────────────────────────────────────────────

create or replace function public.is_admin_cert_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in (
        'executive_director', 'app_manager', 'home_director',
        'compliance_manager', 'office_manager'
      )
  );
$$;
comment on function public.is_admin_cert_access() is
  'Administrator Certificates gate: active user whose PRIMARY functional role is executive_director, app_manager, home_director, compliance_manager or office_manager (the same five seats as is_facility_licensing_access(), kept as a separate function so the two can move independently). Used by every admin_cert_* policy. additional_roles, tab_access and platform admin do not widen it.';
revoke all on function public.is_admin_cert_access() from public, anon;
grant execute on function public.is_admin_cert_access() to authenticated;

-- ── 2. Tables ────────────────────────────────────────────────────────────────

create table public.admin_cert_person (
  id                uuid primary key default gen_random_uuid(),
  staff_id          uuid references public.staff(id) on delete set null,
  user_profile_id   uuid references public.user_profile(id) on delete set null,
  legal_name        text not null check (length(btrim(legal_name)) > 0),
  display_name      text,
  aka_names         text[] not null default '{}',
  dob               date,
  contact_email     text,
  notes_leadership  text,
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
comment on table public.admin_cert_person is
  'A person who holds or is working toward a CCLD RCFE Administrator Certificate. May be a staff row, a login only, or just a name (applicant): staff_id and user_profile_id are both nullable, legal_name is required. legal_name prints on legal documents and the check memo; display_name / aka_names are the everyday names. Contains date of birth. is_admin_cert_access() only. No delete grant (deactivate with active = false). No portal passwords are stored here or anywhere in this feature.';
comment on column public.admin_cert_person.notes_leadership is
  'Leadership notes. NOTE: row security cannot hide one column, so every seat that passes is_admin_cert_access() reads this.';
create unique index admin_cert_person_staff_uniq on public.admin_cert_person (staff_id) where staff_id is not null;
create unique index admin_cert_person_user_profile_uniq on public.admin_cert_person (user_profile_id) where user_profile_id is not null;

create table public.admin_certificate (
  id                          uuid primary key default gen_random_uuid(),
  person_id                   uuid not null references public.admin_cert_person(id) on delete restrict,
  cert_number                 text,
  stage                       text not null default 'not_started'
                                check (stage in ('not_started', 'training', 'exam_scheduled', 'exam_passed_mailing_docs',
                                                 'submitted_to_acb', 'active', 'renewal_window', 'renewal_submitted',
                                                 'expired', 'blocked')),
  blocked_reason              text,
  issued_date                 date,
  expiration_date             date,
  expiration_option           text,
  application_submitted_date  date,
  exam_fee_paid               boolean not null default false,
  application_fee_paid        boolean not null default false,
  certificate_file_url        text,
  notes                       text,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);
comment on table public.admin_certificate is
  'One Administrator Certificate (or application) for a person. stage is a fixed list. is_admin_cert_access() only. No delete grant. certificate_file_url is a plain text pointer: this migration creates no storage bucket, and any bucket added later must be private (CLAUDE.md section 0B).';
create index admin_certificate_person_idx on public.admin_certificate (person_id);
create index admin_certificate_stage_idx on public.admin_certificate (stage);

create table public.admin_cert_home (
  id              uuid primary key default gen_random_uuid(),
  certificate_id  uuid not null references public.admin_certificate(id) on delete cascade,
  facility_id     uuid not null references public.facility(id) on delete restrict,
  role            text,
  since_date      date,
  constraint admin_cert_home_one_per_home unique (certificate_id, facility_id)
);
comment on table public.admin_cert_home is
  'Which homes a certificate covers (one person can cover many). One row per certificate + home. is_admin_cert_access() only.';
create index admin_cert_home_facility_idx on public.admin_cert_home (facility_id);

create table public.admin_cert_session (
  id              uuid primary key default gen_random_uuid(),
  certificate_id  uuid not null references public.admin_certificate(id) on delete cascade,
  kind            text not null check (kind in ('training_class', 'exam_attempt_1', 'exam_attempt_2', 'exam_attempt_3')),
  title           text,
  start_at        timestamptz not null,
  location        text,
  status          text not null default 'booked' check (status in ('booked', 'done', 'cancelled', 'moved')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
comment on table public.admin_cert_session is
  'Training classes and exam attempts. start_at is an absolute instant (timestamptz); show and enter it in Pacific time (America/Los_Angeles), never from a UTC date slice (CLAUDE.md section 3 rule 10). is_admin_cert_access() only.';
comment on column public.admin_cert_session.start_at is
  'Absolute instant. Pacific time (America/Los_Angeles) on screen.';
create index admin_cert_session_certificate_idx on public.admin_cert_session (certificate_id, start_at);

create table public.admin_cert_packet_item (
  id              uuid primary key default gen_random_uuid(),
  certificate_id  uuid not null references public.admin_certificate(id) on delete cascade,
  item_key        text not null check (length(btrim(item_key)) > 0),
  done            boolean not null default false,
  done_at         timestamptz,
  constraint admin_cert_packet_item_one_per_key unique (certificate_id, item_key)
);
comment on table public.admin_cert_packet_item is
  'Application packet checklist: one row per certificate + item_key. The item_key list lives in the app, not in this table. is_admin_cert_access() only.';

create table public.admin_cert_update (
  id              uuid primary key default gen_random_uuid(),
  certificate_id  uuid not null references public.admin_certificate(id) on delete restrict,
  note            text not null check (length(btrim(note)) > 0),
  created_by      uuid,
  created_at      timestamptz not null default now()
);
comment on table public.admin_cert_update is
  'Dated updates log for a certificate. Append-only: select and insert only, no update or delete grant. created_by (effective_actor_uuid of the real login) and created_at are stamped by trigger and a client-supplied value is overwritten.';
create index admin_cert_update_certificate_idx on public.admin_cert_update (certificate_id, created_at desc);

create table public.admin_cert_settings (
  id                smallint primary key default 1 check (id = 1),
  heads_up_days     integer not null default 180 check (heads_up_days > 0),
  window_days       integer not null default 90  check (window_days > 0),
  due_days          integer not null default 60  check (due_days > 0),
  escalate_days     integer not null default 30  check (escalate_days > 0),
  late_fee_amount   numeric(10, 2) not null default 300 check (late_fee_amount >= 0)
);
comment on table public.admin_cert_settings is
  'Single row (id = 1) of adjustable numbers for the certificate reminders. Select and update only (no insert / delete grant, and the CHECK refuses a second row). is_admin_cert_access() only.';
-- The one row. Defaults are the decided numbers: 180 / 90 / 60 / 30 days and a 300.00 late fee.
insert into public.admin_cert_settings (id) values (1);

-- ── 3. updated_at and the append-only log stamp ─────────────────────────────

create trigger admin_cert_person_set_updated_at before update on public.admin_cert_person
  for each row execute function public.set_updated_at();
create trigger admin_certificate_set_updated_at before update on public.admin_certificate
  for each row execute function public.set_updated_at();
create trigger admin_cert_session_set_updated_at before update on public.admin_cert_session
  for each row execute function public.set_updated_at();

-- SECURITY INVOKER. For a signed-in insert the author and time come from the database, never from the browser.
-- "Who" uses the attribution mapping (effective_actor_uuid); the gate above reads the real auth.uid().
create or replace function public.admin_cert_update_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    new.created_by := public.effective_actor_uuid(auth.uid());
    new.created_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_update_stamp() from public, anon, authenticated;
create trigger admin_cert_update_stamp before insert on public.admin_cert_update
  for each row execute function public.admin_cert_update_stamp();

-- ── 4. Row security and grants ──────────────────────────────────────────────

alter table public.admin_cert_person       enable row level security;
alter table public.admin_certificate       enable row level security;
alter table public.admin_cert_home         enable row level security;
alter table public.admin_cert_session      enable row level security;
alter table public.admin_cert_packet_item  enable row level security;
alter table public.admin_cert_update       enable row level security;
alter table public.admin_cert_settings     enable row level security;

revoke all on public.admin_cert_person, public.admin_certificate, public.admin_cert_home, public.admin_cert_session,
              public.admin_cert_packet_item, public.admin_cert_update, public.admin_cert_settings
  from public, anon, authenticated;

grant select, insert, update         on public.admin_cert_person      to authenticated;
grant select, insert, update         on public.admin_certificate      to authenticated;
grant select, insert, update, delete on public.admin_cert_home        to authenticated;
grant select, insert, update, delete on public.admin_cert_session     to authenticated;
grant select, insert, update, delete on public.admin_cert_packet_item to authenticated;
grant select, insert                 on public.admin_cert_update      to authenticated;
grant select, update                 on public.admin_cert_settings    to authenticated;

-- admin_cert_person
create policy admin_cert_person_select on public.admin_cert_person
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_person_insert on public.admin_cert_person
  for insert to authenticated with check ((select public.is_admin_cert_access()));
create policy admin_cert_person_update on public.admin_cert_person
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));

-- admin_certificate
create policy admin_certificate_select on public.admin_certificate
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_certificate_insert on public.admin_certificate
  for insert to authenticated with check ((select public.is_admin_cert_access()));
create policy admin_certificate_update on public.admin_certificate
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));

-- admin_cert_home
create policy admin_cert_home_select on public.admin_cert_home
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_home_insert on public.admin_cert_home
  for insert to authenticated with check ((select public.is_admin_cert_access()));
create policy admin_cert_home_update on public.admin_cert_home
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));
create policy admin_cert_home_delete on public.admin_cert_home
  for delete to authenticated using ((select public.is_admin_cert_access()));

-- admin_cert_session
create policy admin_cert_session_select on public.admin_cert_session
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_session_insert on public.admin_cert_session
  for insert to authenticated with check ((select public.is_admin_cert_access()));
create policy admin_cert_session_update on public.admin_cert_session
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));
create policy admin_cert_session_delete on public.admin_cert_session
  for delete to authenticated using ((select public.is_admin_cert_access()));

-- admin_cert_packet_item
create policy admin_cert_packet_item_select on public.admin_cert_packet_item
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_packet_item_insert on public.admin_cert_packet_item
  for insert to authenticated with check ((select public.is_admin_cert_access()));
create policy admin_cert_packet_item_update on public.admin_cert_packet_item
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));
create policy admin_cert_packet_item_delete on public.admin_cert_packet_item
  for delete to authenticated using ((select public.is_admin_cert_access()));

-- admin_cert_update (append-only: no update / delete policy and no such grant)
create policy admin_cert_update_select on public.admin_cert_update
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_update_insert on public.admin_cert_update
  for insert to authenticated with check ((select public.is_admin_cert_access()));

-- admin_cert_settings (one row: no insert / delete policy and no such grant)
create policy admin_cert_settings_select on public.admin_cert_settings
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_settings_update on public.admin_cert_settings
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_admin_cert_access()));

-- ── 5. facility: two NEW nullable columns, left blank ───────────────────────
-- facility keeps its existing open policy (not changed here). These two columns are therefore readable and writable by any
-- signed-in login through facility; they hold only a certificate id and a date, never a name or a number. Gating who may
-- set them is a separate decision (see the PR notes).

alter table public.facility
  add column administrator_on_record_cert_id uuid references public.admin_certificate(id) on delete set null,
  add column administrator_on_record_since   date;
comment on column public.facility.administrator_on_record_cert_id is
  'The administrator certificate of the administrator on record for this home. NULL = not set. Added with the Administrator Certificates tables; left blank on purpose. The old administrator_name / administrator_contact columns are unchanged.';
comment on column public.facility.administrator_on_record_since is
  'Date the administrator on record took that role at this home. NULL = not set.';
