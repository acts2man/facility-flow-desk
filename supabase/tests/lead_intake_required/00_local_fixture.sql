-- Throwaway-cluster fixture ONLY (scripts/verify-lead-intake-required-sql.sh).
-- Minimal shapes of what 20261115230000_lead_intake_required.sql touches,
-- read from live 2026-11-15: the lead table as it stands BEFORE this migration
-- (old lead_source_check + the three agent_payment CHECKs), payer_alias,
-- user_profile, audit_log, auth.uid() and effective_actor_uuid().
-- Nothing here touches the live database. Never run this against live.
\set ON_ERROR_STOP on

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create role anon nologin;
create role authenticated nologin;

create table public.payer_alias (id uuid primary key default gen_random_uuid(), alias text not null, active boolean not null default true);
create table public.user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text);
create table public.audit_log (
  id uuid primary key default gen_random_uuid(), occurred_at timestamptz not null, actor_id uuid, actor_email text,
  actor_name text, source text not null, event_category text not null, action text not null, entity_type text,
  entity_id text, resident_id text, field_changes jsonb, ip_address text, user_agent text, notes text);

-- Same body as live (the real seat ids are replaced by fixture ids: the
-- mapping behaviour, not the ids, is what the test pins).
create or replace function public.effective_actor_uuid(p_uid uuid default null) returns uuid
language sql stable set search_path to 'public' as $$
  select case coalesce(p_uid, auth.uid())
           when '00000000-0000-0000-0000-0000000004b1'::uuid then '00000000-0000-0000-0000-0000000004b2'::uuid
           else coalesce(p_uid, auth.uid())
         end;
$$;

create table public.lead (
  id uuid primary key default gen_random_uuid(),
  first_name text not null, last_name text not null,
  status text not null default 'lead',
  source text, source_other text, assigned_agent text, notes text,
  payer_alias_id uuid references public.payer_alias(id) on delete set null,
  using_agent boolean not null default false,
  agent_payment_type text, agent_payment_amount numeric(12,2),
  constraint lead_source_check check (source is null or source = any (array[
    'referral','website','agency','walk_in','APFM','Caring.com','Caseworker','Family','Self','other',
    'MasterCare','Pearl''s Placements','All About Seniors','My Heart for Seniors (Judith)'])),
  constraint lead_agent_payment_amount_check check (agent_payment_amount is null or agent_payment_amount >= 0),
  constraint lead_agent_payment_type_check check (agent_payment_type is null or agent_payment_type = any (array['per_contract','other'])),
  constraint lead_agent_payment_requires_agent_check check (
    (using_agent or (agent_payment_type is null and agent_payment_amount is null))
    and (agent_payment_amount is null or (agent_payment_type is not null and agent_payment_type = 'other')))
);

insert into public.payer_alias (id, alias) values ('00000000-0000-0000-0000-0000000000a1', 'Private Pay');
insert into public.user_profile values
  ('00000000-0000-0000-0000-0000000004a1', 'pat@example.com', 'Pat', 'Placer', null),
  ('00000000-0000-0000-0000-0000000004b1', 'owner@example.com', 'Owner', 'Seat', null),
  ('00000000-0000-0000-0000-0000000004b2', 'director@example.com', 'Director', 'Seat', null);

-- Existing leads, shaped like live (legacy and NULL sources, odd advisor
-- values, one Pearl's lead that never got using_agent).
insert into public.lead (id, first_name, last_name, source, assigned_agent, payer_alias_id, using_agent, agent_payment_type) values
  ('00000000-0000-0000-0000-0000000005e1', 'Old', 'Referral', 'referral', 'Mike', null, false, null),
  ('00000000-0000-0000-0000-0000000005e2', 'Old', 'Agency', 'agency', 'Sonia', null, false, null),
  ('00000000-0000-0000-0000-0000000005e3', 'Old', 'Website', 'website', null, '00000000-0000-0000-0000-0000000000a1', false, null),
  ('00000000-0000-0000-0000-0000000005e4', 'Old', 'NoSource', null, 'Miker', null, false, null),
  ('00000000-0000-0000-0000-0000000005e5', 'Old', 'Pearls', 'Pearl''s Placements', 'Amada Senior Care (Cordis)', null, false, null),
  ('00000000-0000-0000-0000-0000000005e6', 'Old', 'Agent', 'All About Seniors', null, null, true, 'per_contract');
