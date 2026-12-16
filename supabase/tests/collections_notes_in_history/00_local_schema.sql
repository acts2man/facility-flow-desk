-- Minimal model of the live objects 20261216222000 touches (columns and
-- trigger set read from live 2026-12-16). Bodies of untouched helpers are stubs.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.user_profile (id uuid primary key, email text not null, first_name text,
  last_name text, display_name text);
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text);
create table public.payer_alias (id uuid primary key default gen_random_uuid(), alias text, collections_track text);
create table public.collections_cadence (track text primary key, weekly_report_dow int);
create table public.collection_case (id uuid primary key default gen_random_uuid(), resident_id uuid not null,
  llc_id text, payer_alias_id uuid, status text not null default 'active', balance_due numeric not null default 0,
  next_follow_up_date date, last_attempt_date date, attempt_count int not null default 0,
  closed_at timestamptz, notes text, created_at timestamptz not null default now(), payer_name text);
create table public.collection_effort (id uuid primary key default gen_random_uuid(),
  collection_case_id uuid not null, resident_id uuid, llc_id text, payer_alias_id uuid, invoice_id uuid,
  contact_date date not null default ((now() at time zone 'America/Los_Angeles'))::date,
  contact_method text, outcome text, amount_collected numeric not null default 0, promised_amount numeric,
  follow_up_date date, contact_name text, performed_by text, notes text,
  created_at timestamptz not null default now());
alter table public.collection_effort add constraint collection_effort_outcome_check
  check (outcome = any (array['no_answer','left_voicemail','spoke_to_rp','payment_promised',
    'payment_received','refused','bad_contact','disputed','escalated','statement_sent','reminder_resent','other']));
create table public.collections_worklist_item (id uuid primary key default gen_random_uuid(),
  work_date date not null, collection_case_id uuid, status text not null default 'open', completed_at timestamptz);
create table public.collections_followup_rule (outcome text, contact_method text, payer_kind text,
  days_until_next int, closes_case boolean, also_day_after_promise boolean, escalates boolean, label text);
insert into public.collections_followup_rule values
  ('other',null,'any',3,false,false,false,'Other'),('no_answer',null,'any',2,false,false,false,'No answer'),
  ('spoke_to_rp',null,'any',3,false,false,false,'Spoke');
create table public.promise_to_pay (collection_case_id uuid, promise_date date, status text);
create table public.system_alert (alert_type text, alert_domain text, severity text, notify_roles text[],
  context_key text unique, title text, description text, action_url text, triggered_at timestamptz,
  source_entity_type text, escalation_status text);
create table public.resident_note (id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text,
  note_type text not null, body text, author_user_id uuid, deleted_at timestamptz,
  created_at timestamptz default now());

create function public.collections_payer_kind(uuid) returns text language sql as $$ select 'private'::text $$;
create function public.collections_case_overdue_balance(uuid) returns numeric language sql as $$ select 1::numeric $$;
create function public.collection_effort_is_resend(p_outcome text, p_notes text) returns boolean
  language sql immutable set search_path to 'public' as $f$
  select coalesce(p_outcome,'') = 'reminder_resent'
      or lower(btrim(coalesce(p_notes,''))) like 'invoice reminder resent%'; $f$;
create function public.collection_effort_is_attempt(p_outcome text, p_method text, p_notes text)
  returns boolean language sql immutable set search_path = public as $$
  select not public.collection_effort_is_resend(p_outcome, p_notes)
     and coalesce(p_outcome,'') <> 'statement_sent' and coalesce(p_method,'') <> 'system'; $$;
create function public.block_collection_effort_mutation() returns trigger language plpgsql as
  $$ begin raise exception 'collection_effort is append-only'; end $$;
create function public.stamp_collection_effort_actor() returns trigger language plpgsql as
  $$ begin if new.performed_by is null then new.performed_by := auth.uid()::text; end if; return new; end $$;
create function public.normalize_collection_effort_values() returns trigger language plpgsql as
  $$ begin return new; end $$;
create function public.apply_collection_effort_followup() returns trigger language plpgsql as
  $$ begin update collection_case set last_attempt_date = new.contact_date where id = new.collection_case_id; return new; end $$;
create trigger collection_effort_followup after insert on public.collection_effort for each row execute function apply_collection_effort_followup();
create trigger collection_effort_no_delete before delete on public.collection_effort for each row execute function block_collection_effort_mutation();
create trigger collection_effort_no_update before update on public.collection_effort for each row execute function block_collection_effort_mutation();
create trigger collection_effort_stamp_actor before insert on public.collection_effort for each row execute function stamp_collection_effort_actor();
create trigger trg_normalize_collection_effort before insert or update of contact_method, outcome on public.collection_effort for each row execute function normalize_collection_effort_values();
