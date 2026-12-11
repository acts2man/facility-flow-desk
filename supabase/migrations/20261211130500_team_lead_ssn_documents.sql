-- Team Leads (compliance_manager) may open the documents that carry an SSN, and
-- nothing that carries a bank or card number. Owner decision 2026-12-11.
--
--   Team Lead MAY   : Social Security Card, Cheema packet (resident), W-9 (staff)
--   Team Lead MAY NOT: ACH / Credit Card Form (resident), ACH Info (staff)
--
-- Every other seat is unchanged: the document allow-list (_can_access_sensitive_docs())
-- still opens ALL locked documents; placement agents, overseers, home admin, home
-- director, caregivers and everyone else still open none.
--
-- _can_access_sensitive_docs() IS NOT TOUCHED and must never gain compliance_manager:
-- it is the "all locked documents" gate, so adding the role there would open the
-- ACH / Credit Card forms and the staff ACH files.
--
-- WHAT THIS ADDS (one rule, in one place):
--   public.can_open_pin_locked_doc(p_doc_type text)
--     = _can_access_sensitive_docs()
--       OR ( _can_access_ssn() AND p_doc_type IN ('social_security_card','cheema_packet','w9') )
--   The second arm is only ever true for a seat that has the SSN PIN but not the
--   document allow-list, i.e. a Team Lead. A NULL / unknown type fails closed (only
--   the allow-list passes). src/lib/pinPolicy.js TEAM_LEAD_DOC_TYPES is its twin;
--   teamLeadDocTypes.test.js fails if the two lists differ.
--
-- WHAT CHANGES (two functions, each keeps its signature, owner, grants and
-- search_path; CREATE OR REPLACE):
--   verify_sensitive_doc_pin(pin, purpose, resident_id, document_id)
--     gate  was  not _can_access_sensitive_docs()
--           now  not can_open_pin_locked_doc(<type of p_document_id>)
--     The type is read from the document itself (staff_sensitive_document.doc_type,
--     else resident_document.document_type), never from anything the caller types.
--     No document id (a resident upload) or an id that matches nothing = no type =
--     allow-list only, so a Team Lead cannot upload or open an ACH / Credit Card
--     form. The PIN check, the 5-try / 15-minute lock and the logging are
--     _check_sensitive_doc_pin(), untouched.
--   staff_sensitive_docs_list(staff_id)
--     gate  was  not _can_access_sensitive_docs()
--           now  not (_can_access_sensitive_docs() or can_open_pin_locked_doc('w9'))
--     and rows are filtered by can_open_pin_locked_doc(doc_type), so a Team Lead
--     sees W-9 rows only, never an ACH row. The answer also carries `doc_types`,
--     the staff tabs this caller may use, so the screen can say "No access" on the
--     ACH Info tab instead of showing an empty tab with an Upload button.
--
-- NOT CHANGED, on purpose:
--   * verify_ssn_pin() (the PIN check behind the Cheema / Social Security Card
--     link, gated on _can_access_ssn()): a Team Lead already passes it. It only
--     checks the PIN; it hands out no file.
--   * _guard_pin_locked_resident_document() (still blocks every direct write of an
--     ach_cc_form row), the policies on both access logs, and the storage rules.
--   * KNOWN GAP, pre-existing: Cheema / Social Security Card FILES sit in the
--     resident-documents bucket (policy app_buckets_all) and resident_document has
--     authenticated_all, so for those two types the PIN is a screen rule, not a
--     database one, for EVERY role. This migration does not change that.
--
-- SECURITY DEFINER: the new function and both replaced ones revoke PUBLIC and anon
-- below (no-ops for the two existing functions on live) so
-- scripts/lint-definer-grants.mjs sees the file close them. can_open_pin_locked_doc
-- is executable by authenticated only: the edge function calls it with the caller's
-- own token.

create or replace function public.can_open_pin_locked_doc(p_doc_type text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(
    public._can_access_sensitive_docs()
    or (public._can_access_ssn()
        and p_doc_type = any (array['social_security_card', 'cheema_packet', 'w9'])),
    false);
$function$;

revoke all on function public.can_open_pin_locked_doc(text) from public;
revoke all on function public.can_open_pin_locked_doc(text) from anon;
grant execute on function public.can_open_pin_locked_doc(text) to authenticated, service_role;

create or replace function public.verify_sensitive_doc_pin(p_pin text, p_purpose text, p_resident_id uuid default null::uuid, p_document_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_type text;
begin
  -- The document's own type decides who may open it (never a caller-supplied type).
  if p_document_id is not null then
    select d.doc_type into v_type from staff_sensitive_document d where d.id = p_document_id;
    if v_type is null then
      select r.document_type into v_type from resident_document r where r.id = p_document_id;
    end if;
  end if;
  if not can_open_pin_locked_doc(v_type) then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_purpose is null or p_purpose not in ('view', 'upload', 'delete') then
    return jsonb_build_object('error', 'invalid_purpose');
  end if;
  return _check_sensitive_doc_pin(p_pin, p_purpose, p_resident_id, p_document_id) - 'attempt_failed';
end;
$function$;

revoke all on function public.verify_sensitive_doc_pin(text, text, uuid, uuid) from public;
revoke all on function public.verify_sensitive_doc_pin(text, text, uuid, uuid) from anon;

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
      select jsonb_agg(t order by t) from unnest(array['w9', 'ach']) t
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
