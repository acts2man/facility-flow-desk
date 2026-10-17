-- Minimal shapes of the tables 20261012014135_lead_card_groundwork.sql touches
-- or references, with lead's pre-migration Source CHECK (read from live
-- 2026-10-12). Nothing here touches the live database.
\set ON_ERROR_STOP on

create table public.facility (id uuid primary key, name text not null, home_number text, status text);
create table public.payer_alias (id uuid primary key, alias text not null, active boolean);
create table public.lead (
  id uuid primary key default gen_random_uuid(),
  first_name text not null,
  last_name text not null,
  status text not null default 'new',
  source text,
  assigned_agent text,
  payer_alias_id uuid references public.payer_alias(id) on delete set null,
  constraint lead_source_check check ((source is null) or (source = any (array[
    'referral','website','agency','walk_in','APFM','Caring.com','Caseworker','Family','Self','other']::text[])))
);

insert into public.facility values
  ('00000000-0000-0000-0000-0000000000f1', 'Oak', '23', 'active');
insert into public.payer_alias values
  ('00000000-0000-0000-0000-0000000000a1', 'Kaiser', true),
  ('00000000-0000-0000-0000-0000000000a2', 'ILS', true);
-- Pre-existing rows with legacy sources: the migration must not touch them.
insert into public.lead (id, first_name, last_name, source) values
  ('00000000-0000-0000-0000-0000000000e1', 'Old', 'Referral', 'referral'),
  ('00000000-0000-0000-0000-0000000000e2', 'Old', 'Agency', 'agency'),
  ('00000000-0000-0000-0000-0000000000e3', 'Old', 'None', null);
