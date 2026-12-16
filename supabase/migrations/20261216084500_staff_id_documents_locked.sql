-- Staff identity documents go behind the PIN lock (owner decision 2026-12-16).
--
-- Three new staff document types join W-9 and ACH Info on the staff profile's
-- PIN-locked tabs, in the private staff-sensitive-documents bucket, opened only
-- through the sensitive-doc-access edge function after the PIN:
--   social_security_card  Social Security Card
--   passport              Passport
--   photo_id              Photo ID (driver's license, state ID)
-- Needed before the Trello import (Jan's board holds staff SS cards, passports
-- and photo IDs).
--
-- WHO MAY OPEN THEM:
--   * every seat of _can_access_sensitive_docs() opens all five types, as today;
--   * a seat that only has _can_access_ssn() (Team Lead, Home Director) opens
--     social_security_card (already on the list, same rule as residents), W-9 as
--     today, and now passport and photo_id (owner decision 2026-12-16: "THEY
--     SHOULD"). Still never ACH or the resident ACH / Credit Card form.
--
-- WHAT CHANGES
--   * the doc_type CHECK on staff_sensitive_document (0 rows of the new types; the
--     5 live rows are all 'ach', so the new CHECK validates).
--   * staff_sensitive_docs_list(): only the `doc_types` list of tabs grows. Body is
--     live's (md5 0f90c75e174119d21a0e2f7b7386fa03, read 2026-12-16) with that one
--     array changed. Signature, owner, grants and search_path unchanged.
--
--   * can_open_pin_locked_doc(): passport and photo_id join the SSN-seat list.
--     Body is live's (md5 f78f422e58570679879cd997025048fb) with that array grown.
--     JS twin: TEAM_LEAD_DOC_TYPES in src/lib/pinPolicy.js.
--
-- NOT CHANGED: verify_sensitive_doc_pin(),
-- _can_access_sensitive_docs(), _can_access_ssn(), the bucket, the access log.
-- The 19 files already on the older, unlocked "ID / Passport" tab
-- (care_home_file) are not moved; moving them is a separate step.

alter table public.staff_sensitive_document
  drop constraint staff_sensitive_document_doc_type_check;
alter table public.staff_sensitive_document
  add constraint staff_sensitive_document_doc_type_check
  check (doc_type = any (array['w9', 'ach', 'social_security_card', 'passport', 'photo_id']));

create or replace function public.can_open_pin_locked_doc(p_doc_type text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(
    public._can_access_sensitive_docs()
    or (public._can_access_ssn()
        and p_doc_type = any (array['social_security_card', 'cheema_packet', 'w9', 'passport', 'photo_id'])),
    false);
$function$;

revoke all on function public.can_open_pin_locked_doc(text) from public;
revoke all on function public.can_open_pin_locked_doc(text) from anon;

create or replace function public.staff_sensitive_docs_list(p_staff_id uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not (_can_access_sensitive_docs() or can_open_pin_locked_doc('w9')) then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  return jsonb_build_object(
    'success', true,
    'doc_types', coalesce((
      select jsonb_agg(t order by t) from unnest(array['w9', 'ach', 'social_security_card', 'passport', 'photo_id']) t
       where can_open_pin_locked_doc(t)), '[]'::jsonb),
    'docs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id,
               'doc_type', d.doc_type,
               'created_at', d.created_at,
               'uploaded_by_email', d.uploaded_by_email,
               'uploaded_by_name', coalesce(
                  nullif(btrim(p.display_name), ''),
                  nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '')))
             order by d.created_at desc)
        from staff_sensitive_document d
        left join user_profile p on p.id = d.uploaded_by
       where d.staff_id = p_staff_id
         and can_open_pin_locked_doc(d.doc_type)), '[]'::jsonb));
end;
$function$;

revoke all on function public.staff_sensitive_docs_list(uuid) from public;
revoke all on function public.staff_sensitive_docs_list(uuid) from anon;

notify pgrst, 'reload schema';
