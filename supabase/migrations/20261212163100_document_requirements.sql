-- Document requirements: what a resident and a staff member must have on file, plus a read-only "missing documents" check.
-- (DRAFT, pending owner approval; not live until merged. The switch ships OFF and every requirement row ships INACTIVE.)
--
-- WHAT THIS ADDS (nothing existing is changed, dropped or loosened):
--   1. public.document_requirement: one row per (kind, doc_type). kind = 'resident' or 'staff'. required_when says WHEN it is required
--      (only 'always' exists today; a conditional rule is a later decision). active = false means "not enforced". EVERY seeded row is
--      inserted with active left at its default (false).
--   2. overseer_rule key 'document_requirements_enabled' (seeded false, on conflict do nothing) and
--      public.document_requirements_enabled() to read it (same shape as appointment_tasks_enabled()).
--   3. public.missing_resident_documents(resident_id) and public.missing_staff_documents(staff_id): read-only, STABLE. They return nothing
--      unless the switch is true AND the requirement is active AND the person is active AND no matching document is on file.
--
-- WHO CAN READ / WRITE (plain words):
--   * document_requirement: RLS on. No access for anon / PUBLIC. A signed-in login reads it only through can_manage_document_requirements()
--     (primary functional role executive_director or app_manager); the same two roles may insert and update. Nobody may delete (retire a
--     row with active = false). service_role and the table owner bypass row security.
--   * missing_resident_documents(): an active login who is NOT an overseer (overseer_lock_applies()) and whose primary role is app_manager,
--     executive_director, office_manager, compliance_manager, home_director, accounting_manager, resident_services_coordinator or
--     placement_agent, or a platform admin. Anyone else gets 42501. It reads resident_document, which is already open to every signed-in
--     login today, so it exposes nothing new; it returns document labels, never file links.
--   * missing_staff_documents(): can_use_staff_files() (the Part 2 gate in 20261212163000), so it can never tell a login that is locked out
--     of staff files which staff files exist. Anyone else gets 42501.
--
-- WHAT "PRESENT" MEANS:
--   * resident: a resident_document row for that resident with the same document_type and a non-empty file_url.
--   * staff: a care_home_file row with primary_entity_type = 'staff', primary_entity_id = staff.id::text and card_title_or_source_group
--     equal to the requirement's doc_type (the tab label the Staff Documents screen writes, e.g. 'CPR/First Aid').
--   * A requirement is NOT checked for date validity (expiry) here. A card that is on file but expired still counts as present.
--
-- THE SEED LIST IS A PROPOSAL, NOT A LEGAL STATEMENT. It is built only from document types and LIC forms that already exist in the CRM
-- screens. All rows are inactive; nothing is required of anyone until the owner / compliance reviews the list, turns rows on, and turns the
-- switch on. PIN-locked and money documents (ACH / credit card form, Cheema packet, Social Security card, SBA, W-9, ACH info) are left out
-- on purpose: they sit behind other gates and need a "contractors only" style rule that does not exist yet.
--
-- Rollback: supabase/rollbacks/20261212163100_rollback_document_requirements.sql
-- Proof:    supabase/tests/document_requirements/

-- ── 1. who may manage the list ─────────────────────────────────────────────────
create or replace function public.can_manage_document_requirements()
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
      and public.normalize_role(nullif(fa.assigned_role, '')) in ('executive_director', 'app_manager')
  );
$$;
revoke all on function public.can_manage_document_requirements() from public, anon;
grant execute on function public.can_manage_document_requirements() to authenticated, service_role;

-- ── 2. the table ───────────────────────────────────────────────────────────────
create table if not exists public.document_requirement (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('resident', 'staff')),
  doc_type      text not null check (btrim(doc_type) <> ''),
  label         text not null check (btrim(label) <> ''),
  required_when text not null default 'always' check (required_when in ('always')),
  active        boolean not null default false,
  sort_order    integer not null default 100,
  note          text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  updated_by    uuid,
  unique (kind, doc_type)
);

alter table public.document_requirement enable row level security;
revoke all on public.document_requirement from public, anon, authenticated;
grant select, insert, update on public.document_requirement to authenticated;
grant all on public.document_requirement to service_role;

drop policy if exists document_requirement_select on public.document_requirement;
create policy document_requirement_select on public.document_requirement
  for select to authenticated using ((select public.can_manage_document_requirements()));
drop policy if exists document_requirement_insert on public.document_requirement;
create policy document_requirement_insert on public.document_requirement
  for insert to authenticated with check ((select public.can_manage_document_requirements()));
drop policy if exists document_requirement_update on public.document_requirement;
create policy document_requirement_update on public.document_requirement
  for update to authenticated
  using ((select public.can_manage_document_requirements()))
  with check ((select public.can_manage_document_requirements()));

create or replace function public.document_requirement_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  new.updated_by := public.effective_actor_uuid(auth.uid());
  return new;
end;
$$;
drop trigger if exists trg_document_requirement_stamp on public.document_requirement;
create trigger trg_document_requirement_stamp
  before insert or update on public.document_requirement
  for each row execute function public.document_requirement_stamp();

-- ── 3. the switch (ships OFF) ──────────────────────────────────────────────────
insert into public.overseer_rule (key, value, note)
values ('document_requirements_enabled', 'false'::jsonb,
        'Shows the "Missing documents" list on resident and staff pages. Off until the owner has reviewed document_requirement.')
on conflict (key) do nothing;

create or replace function public.document_requirements_enabled()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select r.value in ('true'::jsonb, '"true"'::jsonb)
                   from public.overseer_rule r where r.key = 'document_requirements_enabled'), false);
$$;
revoke all on function public.document_requirements_enabled() from public, anon;
grant execute on function public.document_requirements_enabled() to authenticated, service_role;

-- ── 4. read-only "missing documents" ───────────────────────────────────────────
create or replace function public.missing_resident_documents(p_resident_id uuid)
returns table (doc_type text, label text, required_when text, sort_order integer)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1
    from public.user_profile up
    left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and not public.overseer_lock_applies()
      and (up.role = 'admin'
           or public.normalize_role(nullif(fa.assigned_role, '')) in (
                'app_manager', 'executive_director', 'office_manager', 'compliance_manager', 'home_director',
                'accounting_manager', 'resident_services_coordinator', 'placement_agent'))
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if not public.document_requirements_enabled() then
    return;
  end if;

  return query
  select dr.doc_type, dr.label, dr.required_when, dr.sort_order
  from public.document_requirement dr
  where dr.kind = 'resident'
    and dr.active
    and exists (select 1 from public.resident r
                where r.id = p_resident_id and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false)
    and not exists (select 1 from public.resident_document d
                    where d.resident_id = p_resident_id
                      and d.document_type = dr.doc_type
                      and nullif(btrim(coalesce(d.file_url, '')), '') is not null)
  order by dr.sort_order, dr.label;
end;
$$;
revoke all on function public.missing_resident_documents(uuid) from public, anon;
grant execute on function public.missing_resident_documents(uuid) to authenticated, service_role;

create or replace function public.missing_staff_documents(p_staff_id uuid)
returns table (doc_type text, label text, required_when text, sort_order integer)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_use_staff_files() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if not public.document_requirements_enabled() then
    return;
  end if;

  return query
  select dr.doc_type, dr.label, dr.required_when, dr.sort_order
  from public.document_requirement dr
  where dr.kind = 'staff'
    and dr.active
    and exists (select 1 from public.staff s where s.id = p_staff_id and s.status = 'active')
    and not exists (select 1 from public.care_home_file f
                    where f.primary_entity_type = 'staff'
                      and f.primary_entity_id = p_staff_id::text
                      and f.card_title_or_source_group = dr.doc_type
                      and nullif(btrim(coalesce(f.file_url, '')), '') is not null)
  order by dr.sort_order, dr.label;
end;
$$;
revoke all on function public.missing_staff_documents(uuid) from public, anon;
grant execute on function public.missing_staff_documents(uuid) to authenticated, service_role;

-- ── 5. PROPOSED seed list (every row inactive: the column `active` is deliberately NOT named, so it takes its default, false) ──
insert into public.document_requirement (kind, doc_type, label, sort_order, note) values
  ('resident', 'lic_601',                    'LIC 601 Identification and Emergency Information', 10,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_602',                    'LIC 602A Physician''s Report',                      20,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_603',                    'LIC 603A Resident Appraisal',                       30,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_604a',                   'LIC 604A Admission Agreement',            40,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_625',                    'LIC 625 Appraisal/Needs and Services Plan',         50,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_603_personal_rights',    'LIC 603 Personal Rights',                        60,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_621_personal_property',  'LIC 621 Personal Property & Valuables',          70,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_627_emergency_consent',  'LIC 627 Consent For Emergency Medical Treatment',                        80,  'Proposal. Existing resident document type.'),
  ('resident', 'lic_9158_telecommunications','LIC 9158 Telecommunications Device Notification',                      90,  'Proposal. Existing resident document type.'),
  ('resident', 'tb_test',                    'TB Test',                                          100, 'Proposal. Existing resident document type.'),
  ('resident', 'insurance_card',             'Insurance Card',                                   110, 'Proposal. Existing resident document type.'),
  ('resident', 'drivers_license',            'Driver''s License/ID Card',                     120, 'Proposal. Existing resident document type.'),
  ('resident', 'house_rules',                'House Rules',                                      130, 'Proposal. Existing resident document type.'),
  ('resident', 'admission_agreement_addendum','Admission Agreement Addendum',                    140, 'Proposal. Existing resident document type.'),
  ('staff',    'CPR/First Aid',              'CPR/First Aid',                             10,  'Proposal. Existing Staff Documents tab.'),
  ('staff',    'Health Screening (LIC503)',  'Health Screening (LIC503)',                       20,  'Proposal. Existing Staff Documents tab.'),
  ('staff',    'LIC501',                     'LIC501',                         30,  'Proposal. Existing Staff Documents tab.'),
  ('staff',    'LIC508D',                    'LIC 508 / 508D',               40,  'Proposal. Existing Staff Documents tab.'),
  ('staff',    'Fingerprints',               'Fingerprints',                                     50,  'Proposal. Existing Staff Documents tab.'),
  ('staff',    'Background Check',           'Background Check',                                 60,  'Proposal. Existing Staff Documents tab.'),
  ('staff',    'ID / Passport',              'ID / Passport',                                    70,  'Proposal. Existing Staff Documents tab.')
on conflict (kind, doc_type) do nothing;

notify pgrst, 'reload schema';
