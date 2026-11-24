-- Throwaway model of just enough of the CRM for 01_rollback_test.sql to run on a scratch
-- PostgreSQL cluster: the roles, auth.uid(), the two user tables the gate reads, the
-- attribution helper (live's body, verbatim) and one login per seat the proof names.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
create schema if not exists auth;
-- Same behaviour as Supabase's auth.uid(): the 'sub' of request.jwt.claims, null when absent/blank.
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub', '')::uuid $$;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment to authenticated;

-- live's body, read 2026-11-24
create function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable as $$
  select case coalesce(p_uid, auth.uid())
           when '41e48971-5109-4b7f-b81c-02177f6cf06a'::uuid then '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid
           else coalesce(p_uid, auth.uid()) end; $$;

insert into public.user_profile (id, email, role) values
 ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0','nina@t','admin'),
 ('d3010beb-6d93-410c-a540-d596848d8e50','exec2@t','admin'),
 ('41e48971-5109-4b7f-b81c-02177f6cf06a','troy@t','admin'),
 ('56e8c703-491b-4d22-98b5-cb982d92dd1a','hd@t','user'),
 ('89ee67c1-c54a-499b-856b-17b54e37dea9','tl@t','user'),
 ('115f6bc1-ba33-400d-9dc2-c4a0e1c842e0','acct@t','user'),
 ('0591e9bb-18d4-41e9-857d-5457b8c0260f','cg@t','user'),
 ('4e2c7f9b-da59-41a4-80e8-711fcaf3c0de','om@t','user'),
 ('5a778935-69e0-4545-b5bb-112dea730ab9','it@t','user'),
 ('2d118e7e-a3c5-43d1-930e-699a13c570e0','rsc@t','user'),
 ('cef8117f-9b42-4dd4-80c3-cfc6fe3efa4b','pl@t','user');
insert into public.functional_assignment (user_email, assigned_role) values
 ('nina@t','executive_director'),('exec2@t','executive_director'),('troy@t','app_manager'),
 ('hd@t','home_director'),('tl@t','compliance_manager'),('acct@t','accounting_manager'),
 ('cg@t','caregiver'),('om@t','office_manager'),('it@t','it_department'),
 ('rsc@t','resident_services_coordinator'),('pl@t','placement_agent');
