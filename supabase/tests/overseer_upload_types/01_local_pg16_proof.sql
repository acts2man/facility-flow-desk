-- Local PG16 proof for 20261227090000: stub table, real policy text from the migration. Ends with a verdict row.
do $$ begin
 if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
create function public.overseer_lock_applies() returns boolean language sql stable as $$ select coalesce(current_setting('t.ov',true),'')='1' $$;
create function public.overseer_visible_doc_types() returns text[] language sql immutable as $$ select array['lic_602','lic_603','lic_625','pcs_form','insurance_card'] $$;
create table public.resident_document(id serial primary key, document_type text);
alter table public.resident_document enable row level security;
create policy ins on public.resident_document for insert to authenticated with check (true);
grant all on public.resident_document to authenticated; grant usage on all sequences in schema public to authenticated;
create policy resident_document_overseer_insert_pcs_only on public.resident_document as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or document_type = 'pcs_form');
create table res(n text, ok boolean);
create function try_ins(p_ov text, p_type text) returns boolean language plpgsql as $$ begin
 perform set_config('t.ov', p_ov, false); set local role authenticated;
 begin insert into public.resident_document(document_type) values (p_type); reset role; return true;
 exception when insufficient_privilege then reset role; return false; end; end $$;
insert into res select 'before: overseer lic_602 refused', not try_ins('1','lic_602');
\i supabase/migrations/20261227090000_overseer_document_upload_types.sql
insert into res select 'overseer lic_602 allowed', try_ins('1','lic_602');
insert into res select 'overseer lic_603 allowed', try_ins('1','lic_603');
insert into res select 'overseer lic_625 allowed', try_ins('1','lic_625');
insert into res select 'overseer pcs_form allowed', try_ins('1','pcs_form');
insert into res select 'overseer social_security_card refused', not try_ins('1','social_security_card');
insert into res select 'overseer ach_cc_form refused', not try_ins('1','ach_cc_form');
insert into res select 'overseer null type refused', not try_ins('1',null);
insert into res select 'non-overseer anything allowed', try_ins('0','social_security_card');
\i supabase/rollbacks/20261227090000_rollback_overseer_document_upload_types.sql
insert into res select 'rollback: lic_602 refused again', not try_ins('1','lic_602');
insert into res select 'rollback: pcs_form allowed', try_ins('1','pcs_form');
select case when bool_and(ok) then 'ALL PASS|'||count(*)||'|0' else 'FAIL' end from res;
select n from res where not ok;
