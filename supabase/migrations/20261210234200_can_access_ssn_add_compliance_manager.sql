-- Team Leads (functional role `compliance_manager`) may view and enter SSNs.
-- Owner decision 2026-12-10.
--
-- WHAT CHANGES: exactly one role string is added to public._can_access_ssn()'s
-- allow-list. Nothing else about the function changes - same signature, same
-- LANGUAGE sql, same SECURITY INVOKER, same VOLATILE, no search_path added, and
-- CREATE OR REPLACE keeps the existing grants. The body below was read from live
-- on 2026-12-10 and is reproduced verbatim apart from that one role and the line
-- endings (live carries CRLF inside the body; this file is Unix, per repo rules).
--
-- FIRST COMMITTED COPY. _can_access_ssn() is created in no migration on `main` -
-- it is one of the live-only objects §0A describes. This file is its first
-- committed definition, like 20261016_cpr_renewal_alerts.sql was for
-- refresh_compliance_alerts(). A from-empty replay still cannot build this
-- schema; that is the existing baseline problem, not something this file adds.
--
-- WHAT PICKS THE CHANGE UP (every live caller of _can_access_ssn(), read
-- 2026-12-10). The 6-digit PIN requirement and the ssn_access_log writes inside
-- each one are untouched:
--   reveal_ssn, edit_ssn, verify_ssn_pin     - resident / staff / vendor SSNs
--   save_staff_tax_id, save_vendor_tax_id    - first-time tax-id entry
--   reveal_facility_credential (2 overloads) - care-home credentials, incl. the
--   save_facility_credential   (2 overloads)   'license' gap noted in CLAUDE.md §10
--   policy credential_access_log_read        - the credential access log
-- A Team Lead therefore also gains the facility-credential and credential-log
-- surfaces. That follows from reusing this one gate rather than inventing a
-- second one, and for care-home licence credentials it matches the access
-- compliance_manager already has via is_facility_licensing_access().
--
-- NOT CHANGED, AND THIS MATTERS: public._can_access_sensitive_docs() (Cheema /
-- SS Card documents) is deliberately left exactly as it is, per the owner's
-- instruction. It was ALSO the gate behind sensitive_doc_pin_status() ->
-- get_ssn_pin_status(), which every SSN screen calls first, and behind
-- set_sensitive_doc_pin() -> set_ssn_pin(), which creates the PIN that
-- reveal_ssn/edit_ssn require. Owner decision 2026-12-11 (option 2): those two
-- functions now also accept _can_access_ssn(), and sensitive_doc_pin_status()
-- returns a separate documents-only flag, `can_access_docs`. That is done in
-- the follow-up migration 20261211060758_pin_status_docs_flag_team_lead_pin.sql;
-- both migrations must merge together for a Team Lead to reach SSNs end to end.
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
         'compliance_manager'))
  );
$function$;

notify pgrst, 'reload schema';
