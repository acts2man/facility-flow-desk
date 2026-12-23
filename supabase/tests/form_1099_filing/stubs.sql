-- Minimal stand-ins for the live objects. Fixture values are invented.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists auth;
create schema if not exists vault;
create table public.proof_ctx (uid uuid, finance boolean, ssn boolean, pin_ok boolean, payout boolean);
insert into public.proof_ctx values ('00000000-0000-0000-0000-0000000000aa', true, true, true, true);
grant select on public.proof_ctx to authenticated;
create function auth.uid() returns uuid language sql stable as $$ select uid from public.proof_ctx $$;
grant usage on schema auth to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
create table vault.decrypted_secrets (name text, decrypted_secret text);
insert into vault.decrypted_secrets values ('ssn_enc_key', 'proof-key');
create table public.user_profile (id uuid primary key, email text);
insert into public.user_profile values ('00000000-0000-0000-0000-0000000000aa', 'proof@example.test');
create function public.has_finance_access() returns boolean language sql stable security definer set search_path = public, pg_temp as $$ select finance from proof_ctx $$;
create function public._can_access_ssn() returns boolean language sql stable security definer set search_path = public, pg_temp as $$ select ssn from proof_ctx $$;
-- can_run_payout(): true only for the payroll seats (app_manager / executive_director / office_manager).
create function public.can_run_payout() returns boolean language sql stable security definer set search_path = public, pg_temp as $$ select payout from proof_ctx $$;
create table public.pin_calls (purpose text);
create function public._check_sensitive_doc_pin(p_pin text, p_purpose text, p_resident_id uuid, p_document_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into pin_calls values (p_purpose);
  if p_pin = '123456' and (select pin_ok from proof_ctx) then return jsonb_build_object('success', true); end if;
  return jsonb_build_object('error','INVALID_PIN','attempts_remaining',4,'attempt_failed',true);
end $$;
create table public.ssn_access_log (id bigserial, user_id uuid, user_email text, action text, resident_id uuid, staff_id uuid, policy_id uuid, document_id uuid, vendor_id uuid, success boolean);
create function public.form_1099_threshold(p_tax_year int) returns numeric language sql immutable as $$ select case when p_tax_year >= 2026 then 2000::numeric else 600::numeric end $$;
create table public.llc (llc_id text primary key, name text, dba_name text, ein text, principal_address text, phone text);
insert into public.llc values
 ('LLC-A','Alpha Care LLC',null,'11-1111111','1 Main St, Sacramento, CA 95814',null),
 ('LLC-B','Beta Care LLC',null,'','',null),
 ('LLC-C','Gamma Care LLC',null,'33-3333333','9 Elm St, Sacramento, CA 95814',null);
create table public.vendor (id uuid primary key, legal_name text, w9_on_file boolean, w9_url text, tax_id_type text, tax_id_last4 text, tax_id_encrypted text,
  address_street text, address_city text, address_state text, address_zip text, staff_id uuid);
insert into public.vendor values
 ('00000000-0000-0000-0000-000000000001','Ready Person',true,null,'ssn','6789', encode(extensions.pgp_sym_encrypt('123456789','proof-key'),'base64'),'2 Oak St','Sacramento','CA','95815',null),
 ('00000000-0000-0000-0000-000000000002',null,false,null,null,null,null,'3 Elm St','Sacramento','CA','95816',null),
 ('00000000-0000-0000-0000-000000000003',null,false,'',  'ssn','0000','0123456789abcdef01234567:abcd',null,null,null,null,null),
 ('00000000-0000-0000-0000-000000000004',null,true,null,'ein','4321', encode(extensions.pgp_sym_encrypt('987654321','proof-key'),'base64'),'4 Pine St','Davis','CA','95616',null),
 ('00000000-0000-0000-0000-000000000005',null,true,null,'ssn','5555', encode(extensions.pgp_sym_encrypt('555555555','proof-key'),'base64'),'5 Ash St','Sacramento','Calif','9581',null),
 ('00000000-0000-0000-0000-000000000006',null,true,null,null,'6666', encode(extensions.pgp_sym_encrypt('666666666','proof-key'),'base64'),'6 Fir St','Sacramento','CA','95817-1234',null);
-- The report: what form_1099_report_rows returns (only the columns read are realistic).
create function public.form_1099_report_rows(p_tax_year int)
returns table (form_type text, vendor_id uuid, staff_id uuid, payee_name text, total numeric, by_llc jsonb)
language sql stable as $$
  select * from (values
   ('nec','00000000-0000-0000-0000-000000000001'::uuid,null::uuid,'Ready Person',5000::numeric,'[{"llc_id":"LLC-A","total":3000},{"llc_id":"LLC-B","total":2000}]'::jsonb),
   ('nec','00000000-0000-0000-0000-000000000002'::uuid,null,'No Tin',2500,'[{"llc_id":"LLC-A","total":2500}]'::jsonb),
   ('nec','00000000-0000-0000-0000-000000000003'::uuid,null,'Legacy Tin',2100,'[{"llc_id":"LLC-A","total":2100}]'::jsonb),
   ('misc_rent','00000000-0000-0000-0000-000000000004'::uuid,null,'Landlord',1999.99,'[{"llc_id":"LLC-A","total":1999.99}]'::jsonb),
   ('none','00000000-0000-0000-0000-000000000004'::uuid,null,'Landlord',9000,'[{"llc_id":"LLC-A","total":9000}]'::jsonb),
   ('nec','00000000-0000-0000-0000-000000000005'::uuid,null,'Bad Zip',2200,'[{"llc_id":"LLC-C","total":2200}]'::jsonb),
   ('nec','00000000-0000-0000-0000-000000000006'::uuid,null,'No Type',2300,'[{"llc_id":"LLC-C","total":2300}]'::jsonb),
   ('nec','00000000-0000-0000-0000-000000000001'::uuid,null,'Ready Person',4000,'[{"llc_id":"UNASSIGNED","total":4000}]'::jsonb)
  ) v where p_tax_year in (2026, 2027)
$$;
