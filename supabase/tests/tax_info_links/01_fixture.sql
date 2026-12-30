-- Minimal stand-ins for the live objects the tax info migration uses.
-- Throwaway cluster only (scripts/verify-tax-info-links-sql.sh).
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema extensions; create schema vault; create schema storage;
create extension pgcrypto schema extensions;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, extensions to public;
create table vault.decrypted_secrets (name text, decrypted_secret text);
insert into vault.decrypted_secrets values ('ssn_enc_key', 'test-key-not-secret');
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);

create table public.staff (id uuid primary key default gen_random_uuid(), first_name text, last_name text,
  tax_id_last4 text, tax_id_type text, contact_phone text, contact_email text);
create table public.vendor (id uuid primary key default gen_random_uuid(), name text, display_name text,
  legal_name text, dba_name text, tax_id text, staff_id uuid references public.staff(id), tax_id_encrypted text,
  tax_id_last4 text, tax_id_type text, address_street text, address_city text, address_state text,
  address_zip text, w9_on_file boolean default false, w9_received_at date, contact_phone text,
  contact_email text, created_at timestamptz default now());
create table public.user_profile (id uuid primary key, email text, is_active boolean, finance boolean, ssn boolean);
create table public.ssn_access_log (id uuid primary key default gen_random_uuid(), user_id uuid, user_email text,
  action text, staff_id uuid, vendor_id uuid, resident_id uuid, document_id uuid, success boolean,
  ip_address text, created_at timestamptz default now());
create function public.has_finance_access() returns boolean language sql stable as
  $$ select coalesce((select finance from public.user_profile where id = auth.uid()), false) $$;
create function public._can_access_ssn() returns boolean language sql stable as
  $$ select coalesce((select ssn from public.user_profile where id = auth.uid()), false) $$;
create function public._check_sensitive_doc_pin(p_pin text, p_purpose text, p_resident_id uuid, p_document_id uuid)
  returns jsonb language sql as
  $$ select case when p_pin = '246810' then '{"ok":true}'::jsonb else '{"error":"INVALID_PIN","attempt_failed":true}'::jsonb end $$;
create function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable as $$ select p_uid $$;

-- form_1099_filing_rows stand-in: reads a fixture table, same gate as live.
create table public.fx_filing (vendor_id uuid, staff_id uuid, recipient_name text, form_type text, amount numeric,
  meets_threshold boolean, has_w9 boolean, has_tin boolean, recipient_legal_name text,
  address_street text, address_city text, address_state text, address_zip text);
create function public.form_1099_filing_rows(p_tax_year int)
returns table (vendor_id uuid, staff_id uuid, recipient_name text, form_type text, amount numeric,
  meets_threshold boolean, has_w9 boolean, has_tin boolean, recipient_legal_name text,
  address_street text, address_city text, address_state text, address_zip text)
language plpgsql stable as $$
begin
  if not public.has_finance_access() then raise exception 'Not authorized to read 1099 filing' using errcode = '42501'; end if;
  return query select * from public.fx_filing;
end $$;
grant usage on schema public to anon, authenticated, service_role;
grant select on public.ssn_access_log to service_role;
