-- Lead pipeline Stage 1A: lock down lead_event / lead_document, add lead.payer_alias_id.
--
-- Before this migration both lead_event and lead_document had RLS OFF while
-- anon and authenticated held full table grants, so anyone with the public
-- anon key could read and write them, and every logged-in user (caregivers
-- included) could too.
--
-- After it:
--   * public.can_access_pipeline() mirrors the app's route gate for /pipeline
--     and /leads/:id (src/lib/permissions.js canAccess + ROLE_NAV_ACCESS +
--     TAB_ACCESS_PATHS["Placement"]), plus an is_active check.
--   * lead_event: SELECT + INSERT for pipeline users only (append-only; the app
--     never updates or deletes events).
--   * lead_document: SELECT / INSERT / UPDATE / DELETE for pipeline users only.
--   * anon loses every grant on both tables; authenticated loses TRUNCATE,
--     TRIGGER and REFERENCES (TRUNCATE is not subject to RLS).
--   * service_role (edge functions) bypasses RLS and is unaffected.
--   * lead.payer_alias_id: nullable FK to payer_alias(id), the payer track a
--     lead is on. Nothing writes it yet.
--
-- Storage files (bucket resident-documents, public) are NOT covered here.

-- 1. Pipeline-access predicate ------------------------------------------------
create or replace function public.can_access_pipeline()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- full-access functional roles (canAccess short-circuit; primary role only)
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
             -- roles whose nav list includes /pipeline and /leads/:id (primary or additional)
          or normalize_role(fa.assigned_role) in ('resident_services_coordinator','placement_agent')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['resident_services_coordinator','placement_agent']
             -- "Placement" tab grant
          or coalesce(up.tab_access, '[]'::jsonb) ? 'Placement'
             -- platform admin with no functional role
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$$;

revoke all on function public.can_access_pipeline() from public, anon;
grant execute on function public.can_access_pipeline() to authenticated;

-- 2. lead_event ----------------------------------------------------------------
alter table public.lead_event enable row level security;

revoke all on public.lead_event from anon;
revoke truncate, trigger, references on public.lead_event from authenticated;

drop policy if exists lead_event_select_pipeline on public.lead_event;
create policy lead_event_select_pipeline on public.lead_event
  for select to authenticated
  using (public.can_access_pipeline());

drop policy if exists lead_event_insert_pipeline on public.lead_event;
create policy lead_event_insert_pipeline on public.lead_event
  for insert to authenticated
  with check (
    public.can_access_pipeline()
    -- useActor() can still be resolving (null); when present it must be the caller
    and (actor_user_id is null or actor_user_id = auth.uid()::text)
  );

-- 3. lead_document -------------------------------------------------------------
alter table public.lead_document enable row level security;

revoke all on public.lead_document from anon;
revoke truncate, trigger, references on public.lead_document from authenticated;

drop policy if exists lead_document_select_pipeline on public.lead_document;
create policy lead_document_select_pipeline on public.lead_document
  for select to authenticated
  using (public.can_access_pipeline());

drop policy if exists lead_document_insert_pipeline on public.lead_document;
create policy lead_document_insert_pipeline on public.lead_document
  for insert to authenticated
  with check (public.can_access_pipeline());

drop policy if exists lead_document_update_pipeline on public.lead_document;
create policy lead_document_update_pipeline on public.lead_document
  for update to authenticated
  using (public.can_access_pipeline())
  with check (public.can_access_pipeline());

drop policy if exists lead_document_delete_pipeline on public.lead_document;
create policy lead_document_delete_pipeline on public.lead_document
  for delete to authenticated
  using (public.can_access_pipeline());

-- 4. lead.payer_alias_id -------------------------------------------------------
alter table public.lead
  add column if not exists payer_alias_id uuid
  references public.payer_alias(id) on delete set null;

comment on column public.lead.payer_alias_id is
  'Payer track for this lead (payer_alias.id). Drives the payer-specific pipeline. Nullable; not yet written by the app.';
