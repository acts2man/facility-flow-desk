-- Team Leads (compliance_manager) and Home Directors may open the resident
-- ACH / Credit Card form and the staff ACH Info file, behind the one PIN
-- (owner decision 2026-12-17; replaces "stay locked to them" of 2026-12-11).
--
-- WHAT CHANGES
--   * can_open_pin_locked_doc(): 'ach' (staff ACH Info) and 'ach_cc_form'
--     (resident ACH / Credit Card form) join the SSN-seat list. Body is live's
--     (md5 92674c70b73f359893da67cf7d78dd8b, read 2026-12-17) with that array grown.
--   * verify_sensitive_doc_pin(): a resident upload carries no document id, so its
--     type was unknown (NULL, refused for the SSN seats). A resident-scoped upload
--     with no document id is the ach_cc_form upload (the only resident type that
--     edge function uploads), so it is asked as that type. Every other path is
--     live's body unchanged. The PIN rules (6 digits, 5 tries, 15 minute lock) are
--     untouched.
-- NOT CHANGED: _can_access_sensitive_docs() (it must never gain these two roles),
-- _can_access_ssn(), grants, the buckets, the edge function (it already asks
-- can_open_pin_locked_doc per type). Nobody else gains anything: placement agents,
-- home admins, overseers and caregivers are refused exactly as before.
-- JS twin: TEAM_LEAD_DOC_TYPES in src/lib/pinPolicy.js.

create or replace function public.can_open_pin_locked_doc(p_doc_type text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(
    public._can_access_sensitive_docs()
    or (public._can_access_ssn()
        and p_doc_type = any (array['social_security_card', 'cheema_packet', 'w9', 'passport', 'photo_id', 'ach', 'ach_cc_form'])),
    false);
$function$;

revoke all on function public.can_open_pin_locked_doc(text) from public;
revoke all on function public.can_open_pin_locked_doc(text) from anon;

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
  elsif p_purpose = 'upload' and p_resident_id is not null then
    -- a resident upload has no document yet; the only type it can create is the ACH / Credit Card form
    v_type := 'ach_cc_form';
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

notify pgrst, 'reload schema';
