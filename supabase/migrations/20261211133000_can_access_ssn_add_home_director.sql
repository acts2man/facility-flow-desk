-- Home Directors (functional role `home_director`) get the same SSN and
-- SSN-document access Team Leads (`compliance_manager`) already have.
-- Owner decision 2026-12-11: the Home Director is the Team Leads' boss, so she
-- gets at least what they get.
--
--   Home Director MAY   : reveal / edit SSNs with the one 6-digit PIN, set that
--                         PIN, and open Social Security Card, Cheema packet
--                         (resident) and W-9 (staff) with it.
--   Home Director MAY NOT: ACH / Credit Card Form (resident), ACH Info (staff).
--
-- WHAT CHANGES: exactly one role string is added to public._can_access_ssn()'s
-- allow-list, the same way `compliance_manager` was added by
-- 20261210234200_can_access_ssn_add_compliance_manager.sql. Nothing else about
-- the function changes - same signature, same LANGUAGE sql, same SECURITY
-- INVOKER, same VOLATILE, no search_path added, and CREATE OR REPLACE keeps the
-- existing grants and owner. The body below was read from live on 2026-12-11
-- (md5(prosrc) = 5c51feb34bd9d26805325674b436c948, 395 bytes) and is reproduced
-- verbatim apart from that one role and the line endings (live carries CRLF
-- inside the body; this file is Unix, per repo rules).
--
-- _can_access_sensitive_docs() IS NOT TOUCHED, and must never gain
-- `home_director` any more than it may gain `compliance_manager`: it is the "all
-- PIN-locked documents" gate, so adding the role there would open the resident
-- ACH / Credit Card forms and the staff ACH files, which the owner kept locked.
--
-- WHY ONE ROLE STRING IS THE WHOLE DATABASE CHANGE. Every function behind the
-- SSN and SSN-document surfaces reads one of two gates and carries no role list
-- of its own; verified on live 2026-12-11 by checking each body for
-- `normalize_role` / `assigned_role` (none has either):
--   can_open_pin_locked_doc(type)  = docs-gate OR (SSN-gate AND type in
--                                    social_security_card / cheema_packet / w9)
--   sensitive_doc_pin_status()     'can_access' = docs-gate OR SSN-gate
--   set_sensitive_doc_pin()        gate = docs-gate OR SSN-gate   (set_ssn_pin)
--   verify_sensitive_doc_pin()     gate = can_open_pin_locked_doc(<the
--                                    document's OWN type>, read from
--                                    staff_sensitive_document.doc_type else
--                                    resident_document.document_type)
--   staff_sensitive_docs_list()    gate = docs-gate OR
--                                    can_open_pin_locked_doc('w9'); rows and the
--                                    `doc_types` answer filtered the same way,
--                                    so she sees W-9 rows and never an ACH row
-- so a Home Director passes exactly where a Team Lead passes and is refused
-- exactly where a Team Lead is refused. No second gate, list or flag is added.
--
-- WHAT ELSE PICKS THE CHANGE UP (every other live caller of _can_access_ssn(),
-- read 2026-12-11). The 6-digit PIN requirement, the 5-wrong-tries / 15-minute
-- shared lock in _check_sensitive_doc_pin() and the ssn_access_log /
-- sensitive_doc_access_log writes inside each one are untouched:
--   reveal_ssn, edit_ssn, verify_ssn_pin     - resident / staff / vendor SSNs
--   save_staff_tax_id, save_vendor_tax_id    - first-time tax-id entry
--   reveal_facility_credential (2 overloads) - care-home credentials, incl. the
--   save_facility_credential   (2 overloads)   'license' gap noted in CLAUDE.md §10
--   policy credential_access_log_read        - the credential access log
-- A Home Director therefore also gains the facility-credential and
-- credential-log surfaces. That follows from reusing this one gate rather than
-- inventing a second one, it is the same consequence the Team Lead change
-- accepted, and for care-home licence credentials it matches the access
-- `home_director` already has via is_facility_licensing_access().
--
-- NOT CHANGED ANYWHERE: note access (she already has all five resident note
-- types, read and write, via NOTE_TYPE_MATRIX in src/lib/permissions.js) and
-- note DELETE rights (notesAccess.js canSoftDeleteNote and the note_soft_delete
-- RPC - still author-inside-one-hour, else app_manager / executive_director /
-- admin / accounting_manager). Nobody else moves: placement agents,
-- home_admin, home_overseer (Administrator Overseers), caregivers and every
-- other role are refused exactly as before.
--
-- No grant, revoke, policy or table changes here: _can_access_ssn() is SECURITY
-- INVOKER (not DEFINER), so scripts/lint-definer-grants.mjs has nothing to ask
-- of it, and CREATE OR REPLACE preserves its existing grants.
create or replace function public._can_access_ssn()
 returns boolean
 language sql
as $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in
        ('executive_director','office_manager','accounting_manager',
         'resident_services_coordinator','app_manager','it_department',
         'compliance_manager','home_director'))
  );
$function$;

notify pgrst, 'reload schema';
