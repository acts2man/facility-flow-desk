-- Overseer portal, migration 4: storage locks. Today ONE policy (app_buckets_all, ALL commands, role authenticated) lets ANY signed-in
-- login list, download, upload, replace and delete every file in resident-documents, resident-photos, discharge-paperwork,
-- care-home-files, facility-documents and five other buckets. The overseer's document limits were screen-only.
--
-- WHAT IT DOES: restrictive policies on storage.objects, written to be TRUE for every login that is not an Administrator Overseer, so
-- every other role keeps exactly what it has. An Administrator Overseer can then:
--   * resident-documents: READ only a file whose folder is a resident with an active assignment in her homes AND which is recorded in
--     resident_document with a type on her visible list (the same 26 types as src/lib/overseerDocumentRules.js; a file with no matching
--     record, or any hidden type, is refused). ADD a file only under such a resident's folder. Never replace or delete.
--   * resident-photos: read only for residents in her homes (she cannot add). discharge-paperwork: never read, never add.
--   * ADD is refused in every bucket except her own residents' resident-documents folders and walkthrough-photos (see overseer_can_add_object).
--   * care-home-files (staff documents): an overseer can neither list nor read it (owner decision 2026-12-02). The public URL of a file in it
--     still works for anyone who holds the link; that is unchanged for now.
--   * Not touched here (still open to every signed-in login; see the report): facility-documents, facility-images,
--     care-home-activity, resident-consent, ivr-audio, call-recordings, and the PUBLIC buckets (communication-attachments, and
--     the public links of care-home-files, discharge-paperwork, resident-photos), which anyone with a file's URL can fetch without signing in.
-- ROLLBACK: supabase/rollbacks/20261203120100_rollback_overseer_portal_storage_locks.sql
-- PROOF: supabase/tests/overseer_portal/03_storage_lock_test.sql

create or replace function public.overseer_visible_doc_types() returns text[]
language sql immutable as $$
  select array['lic_601','lic_602','lic_603','lic_625','lic_603_preplacement','lic_604a','insurance_card','tb_test','house_rules',
    'admission_agreement_addendum','form_603','form_604','mc_scorecard','discharge_paperwork','recuperative_agreement','face_sheet',
    'lic_603_personal_rights','lic_621_personal_property','lic_9158_telecommunications','lic_627_emergency_consent','drivers_license',
    'conservatorship_packet','medication_list','after_visit_summary','pcs_form','move_out_form']::text[]
$$;

create or replace function public.overseer_url_decode(t text) returns text
language plpgsql immutable as $$
declare b bytea := ''::bytea; i int := 1; n int := length(t); h text;
begin
  while i <= n loop
    if substr(t, i, 1) = '%' and i + 2 <= n and substr(t, i + 1, 2) ~ '^[0-9A-Fa-f]{2}$' then
      b := b || decode(substr(t, i + 1, 2), 'hex'); i := i + 3;
    else
      b := b || convert_to(substr(t, i, 1), 'UTF8'); i := i + 1;
    end if;
  end loop;
  return convert_from(b, 'UTF8');
exception when others then return t;
end $$;

create or replace function public.overseer_can_read_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then
      public.overseer_can_access_resident(split_part(p_name, '/', 1))
      and exists (select 1 from public.resident_document d
                  where d.resident_id::text = split_part(p_name, '/', 1)
                    and d.document_type = any (public.overseer_visible_doc_types())
                    and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = p_name)
    when p_bucket = 'resident-photos' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'discharge-paperwork' then false
    when p_bucket = 'care-home-files' then false   -- staff documents live here (owner decision 2026-12-02, Option 1): an overseer cannot list or read this bucket
    else true end
$$;

-- ADD: an overseer may add a file ONLY (a) under the folder of a resident in her homes in the PRIVATE resident-documents bucket, or
-- (b) to walkthrough-photos, where the permissive policy walkthrough_photos_insert still decides (this restrictive rule only lets it through).
-- Every other bucket is refused, including the PUBLIC discharge-paperwork bucket (owner decision 2026-12-02). Other roles are unaffected.
create or replace function public.overseer_can_add_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    else false end
$$;

-- REPLACE and DELETE: an overseer never replaces or deletes a stored file in ANY bucket (owner decision 2026-12-02; independent review found the
-- earlier rule still let her replace or delete files in care-home-files, facility-documents and five other buckets). She only adds.
create or replace function public.overseer_can_change_object(p_bucket text) returns boolean
language sql immutable as $$ select false $$;

do $g$
declare f text;
begin
  foreach f in array array['overseer_visible_doc_types()', 'overseer_url_decode(text)', 'overseer_can_read_object(text,text)', 'overseer_can_add_object(text,text)', 'overseer_can_change_object(text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $g$;

-- Literal copies of the revokes in the loop above, for the definer-grant guard.
revoke all on function public.overseer_can_read_object(text,text) from public, anon;
grant execute on function public.overseer_can_read_object(text,text) to authenticated, service_role;
revoke all on function public.overseer_can_add_object(text,text) from public, anon;
grant execute on function public.overseer_can_add_object(text,text) to authenticated, service_role;


drop policy if exists overseer_files_lock_select on storage.objects;
create policy overseer_files_lock_select on storage.objects as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_can_read_object(bucket_id, name));
drop policy if exists overseer_files_lock_insert on storage.objects;
create policy overseer_files_lock_insert on storage.objects as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()) or public.overseer_can_add_object(bucket_id, name));
drop policy if exists overseer_files_lock_update on storage.objects;
create policy overseer_files_lock_update on storage.objects as restrictive for update to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_can_change_object(bucket_id))
  with check (not (select public.overseer_lock_applies()) or public.overseer_can_change_object(bucket_id));
drop policy if exists overseer_files_lock_delete on storage.objects;
create policy overseer_files_lock_delete on storage.objects as restrictive for delete to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_can_change_object(bucket_id));

notify pgrst, 'reload schema';
