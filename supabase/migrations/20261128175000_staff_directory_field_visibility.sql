-- PEOPLE LANE FOLLOW-UP: field-level visibility on public.staff_directory. Owner answers recorded 2026-11-28 (Troy).
-- !! INDEPENDENT REVIEW REQUIRED BEFORE MERGE: this changes who can read staff notes, do-not-rehire details, email-bounce details and tax-ID type. !!
-- Proof (throwaway Postgres):  bash scripts/verify-staff-directory-field-visibility-sql.sh
-- Proof (live, rolled back):   supabase/tests/staff_directory_field_visibility/02_live_dry_run.sql   (one batch that always ends in RAISE EXCEPTION)
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/<this stamp>_rollback_staff_directory_field_visibility.sql
--
-- BEFORE (read from live 2026-11-28, md5 of the view text 8dd24d1b4615ff40529b4a0eeb832270): `staff_directory` is a plain projection of `staff`
-- that every signed-in login can SELECT, so a caregiver read every row's notes, do-not-rehire reason / who / when, email-bounce details and
-- tax-ID type. The previous people PR (20261126031049) removed the PAY columns from it and said these were "a separate decision".
--
-- AFTER: `staff_directory` keeps exactly the same 31 columns, in the same order, with the same types, owner and grants (authenticated = SELECT
-- only). TWELVE columns become `CASE WHEN <gate> THEN <column> END`: a seat that fails the gate gets NULL in that column, row for row, so
-- `select *` keeps working and no screen loses a row. Nothing else about the view changes.
--
--   column(s)                                                                     gate (all read auth.uid(); none takes a role from the client)
--   tax_id_type                                                                   can_see_staff_tax_id_type()
--   notes                                                                         can_see_staff_notes()
--   do_not_rehire (the flag)                                                      can_see_staff_dnr_flag()
--   do_not_rehire_reason, do_not_rehire_by, do_not_rehire_at                      can_see_staff_dnr_detail()
--   email_bounced_at, email_bounce_reason, email_bounce_detail,
--   email_bounce_count, email_last_bounce_at, email_delivery_delayed_at           can_see_staff_email_bounce()
--
-- WHO PASSES (PRIMARY functional role after normalize_role(), so care_home_director counts as home_director; additional_roles never count; an
-- inactive login never passes; a platform admin with NO functional assignment passes every gate, exactly as batch_c_seat() already treats them):
--   tax_id_type     executives = primary executive_director or app_manager ONLY (the same role set as is_legal_exec(); Nina, Mark and Javier hold
--                   executive_director, Troy holds app_manager). office_manager is NOT an executive (owner correction 2026-11-28) and is no
--                   longer admitted by that arm, which therefore does NOT call can_view_staff_pay(). Plus finance (has_finance_access(): platform
--                   admin, "accounting" department / departments entry, or a live finance grant; and primary accounting_manager), and primary
--                   resident_services_coordinator. CONSEQUENCE, stated plainly: a login whose profile department is "accounting" passes the finance
--                   arm whatever its role, so an office_manager in that department still reads tax_id_type (the live office_manager is one).
--                   Changing that is a decision about has_finance_access(), which many other tables depend on, so it is not done here.
--   (office_manager is LEADERSHIP, not an executive: it stays in the notes, do-not-rehire and bounce gates below, by the owner's decision.)
--   notes           app_manager, executive_director, office_manager, compliance_manager (Team Lead) and anyone holding the "Workforce" tab
--                   (= can_edit_staff_nonpay(), the staff managers), plus home_director.
--   do_not_rehire   app_manager, executive_director, office_manager, compliance_manager, home_director, AND every seat that schedules
--                   (can_write_schedule_rows(): the "Workforce", "Workforce:scheduling" and "Workforce:timesheets" tab tokens), AND (owner
--                   decision 2026-11-28) the two page tokens "Workforce:staff-directory" (/staff, /staff/:id, /staff-import) and
--                   "Workforce:staff-data-health" (/staff-data-health): those pages show the flag, count it, filter on it and reject a DNR match
--                   on import, and would otherwise show a false all-clear. The scheduling pickers filter with `!staff.do_not_rehire`; a blank
--                   would read as "not flagged" and list people the database then refuses. The two page tokens get ONLY the flag and the bounce
--                   columns: not notes, not reason / by / at, not tax_id_type.
--   do_not_rehire_* app_manager, executive_director, office_manager, compliance_manager, home_director (no tab token).
--   email_bounce_*  the staff managers and schedulers (the four roles above + "Workforce", "Workforce:scheduling", "Workforce:timesheets"),
--                   home_director, the "Workforce:unavailability" and "Workforce:timecard-approval" tab tokens, and (owner decision 2026-11-28)
--                   the "Workforce:staff-directory" and "Workforce:staff-data-health" page tokens (the data-health page lists bouncing addresses).
--   Owner decision 2026-11-28: compliance_manager (Team Lead) and home_director STAY in the notes and reason / by / at gates, as written.
--
-- WHAT THIS DOES NOT CHANGE
--   * `staff_editor` (the non-pay WRITE view, visible only to can_edit_staff_nonpay() seats) still returns every column. It cannot carry the
--     same CASE: an expression column is not automatically updatable, so the editor would stop accepting writes. KNOWN RESIDUAL (named, owner
--     decision 2026-11-28: NOT tightened in this PR, follow-up needed): every seat that passes can_edit_staff_nonpay() (app_manager,
--     executive_director, office_manager, compliance_manager and any "Workforce" tab holder) still reads ALL TWELVE columns through
--     `staff_editor` if it asks the API for them, including tax_id_type for a Team Lead and reason / by / at for a "Workforce" tab holder.
--     FOLLOW-UP: give those seats a read path that applies the same gates (for example a read-only view with the CASE columns plus a
--     writable editor that omits them), or move the writes to an RPC. This PR narrows the directory only, as asked; the proof prints this
--     residual so it is not mistaken for closed.
--   * The real `staff` table (pay seats only), the scheduling trigger block_schedule_for_do_not_rehire() (SECURITY DEFINER, reads the table, not
--     this view) and block_reactivate_do_not_rehire() (reads OLD/NEW) are untouched, so a blank in the directory can never let a flagged person
--     be scheduled or reactivated.
--   * Edge functions read `staff` as service_role (not this view). service_role bypasses row security but has no auth.uid(), so reading THIS
--     view as service_role would now show these twelve columns blank; no function, trigger or job in the repo does that (checked 2026-11-28).
--   * Contact email / phone, aka_names, status and the other columns stay readable by every signed-in login, as today.
--
-- PRIVILEGES. CREATE OR REPLACE VIEW keeps the owner and the ACL. The five new functions are SECURITY DEFINER (they must read user_profile /
-- functional_assignment, which the caller cannot), so PUBLIC and anon are revoked and only authenticated / service_role may execute them.
-- The view stays owner-rights on purpose (as in 20261126031049): the gate is in each CASE, and the base-table policy would otherwise hide the rows.
--
-- LEDGER: the live ledger max read on 2026-11-28 was 20261127182000; the two storage migrations in flight (20261128131037, 20261128131137)
-- were not in it yet. This stamp is later than all three. Re-check right before merge (CLAUDE.md section 0A, rule 3).

-- ---------------------------------------------------------------------------------------------------------------------------
-- Seat tests. Built on batch_c_seat() (20261125211500): active login, primary role in the list, or a tab token in the list, or a platform
-- admin with no functional assignment. normalize_role() folds the legacy care_home_* names (read from live 2026-11-28).
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.can_see_staff_tax_id_type()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.has_finance_access()
      or public.batch_c_seat(array['app_manager','executive_director','accounting_manager','resident_services_coordinator'], array[]::text[]);
$fn$;

create or replace function public.can_see_staff_notes()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array['Workforce']);
$fn$;

create or replace function public.can_see_staff_dnr_flag()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array['Workforce','Workforce:scheduling','Workforce:timesheets','Workforce:staff-directory','Workforce:staff-data-health']);
$fn$;

create or replace function public.can_see_staff_dnr_detail()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array[]::text[]);
$fn$;

create or replace function public.can_see_staff_email_bounce()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array['Workforce','Workforce:scheduling','Workforce:timesheets','Workforce:unavailability','Workforce:timecard-approval',
                                   'Workforce:staff-directory','Workforce:staff-data-health']);
$fn$;

revoke all on function public.can_see_staff_tax_id_type() from public, anon;
revoke all on function public.can_see_staff_notes()       from public, anon;
revoke all on function public.can_see_staff_dnr_flag()    from public, anon;
revoke all on function public.can_see_staff_dnr_detail()  from public, anon;
revoke all on function public.can_see_staff_email_bounce() from public, anon;
grant execute on function public.can_see_staff_tax_id_type()  to authenticated, service_role;
grant execute on function public.can_see_staff_notes()        to authenticated, service_role;
grant execute on function public.can_see_staff_dnr_flag()     to authenticated, service_role;
grant execute on function public.can_see_staff_dnr_detail()   to authenticated, service_role;
grant execute on function public.can_see_staff_email_bounce() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- The directory view. Same column names, order and types as before: only the twelve expressions below change. `(select fn())` makes each
-- gate an InitPlan, evaluated once per query rather than once per row.
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace view public.staff_directory as
select id, first_name, last_name, role, assigned_facility_id, status, pto_eligible,
       case when (select public.can_see_staff_tax_id_type()) then tax_id_type end                  as tax_id_type,
       contact_email, contact_phone, profile_image_url,
       case when (select public.can_see_staff_notes()) then notes end                              as notes,
       legacy_base44_id, created_at, updated_at, aka_names,
       needs_facility_assignment, esign_consent_at,
       case when (select public.can_see_staff_dnr_flag()) then do_not_rehire end                   as do_not_rehire,
       case when (select public.can_see_staff_dnr_detail()) then do_not_rehire_reason end         as do_not_rehire_reason,
       case when (select public.can_see_staff_dnr_detail()) then do_not_rehire_by end             as do_not_rehire_by,
       case when (select public.can_see_staff_dnr_detail()) then do_not_rehire_at end             as do_not_rehire_at,
       case when (select public.can_see_staff_email_bounce()) then email_bounced_at end            as email_bounced_at,
       case when (select public.can_see_staff_email_bounce()) then email_bounce_reason end         as email_bounce_reason,
       case when (select public.can_see_staff_email_bounce()) then email_bounce_detail end         as email_bounce_detail,
       case when (select public.can_see_staff_email_bounce()) then email_bounce_count end          as email_bounce_count,
       case when (select public.can_see_staff_email_bounce()) then email_last_bounce_at end        as email_last_bounce_at,
       case when (select public.can_see_staff_email_bounce()) then email_delivery_delayed_at end   as email_delivery_delayed_at,
       (pay_rate is not null)                                   as has_pay_rate,
       (coalesce(btrim(payment_method::text), '') <> '')        as has_payment_method,
       (coalesce(btrim(tax_id_last4::text), '') <> '')          as has_tax_id
  from public.staff;

-- Self-check: the view must still have its 31 columns and authenticated must still hold SELECT and nothing else on it. A mismatch aborts
-- the whole migration (CREATE OR REPLACE VIEW already refuses a changed column name or type; this also catches a privilege drift).
do $chk$
declare n int; priv text;
begin
  select count(*) into n from pg_attribute where attrelid = 'public.staff_directory'::regclass and attnum > 0 and not attisdropped;
  if n <> 31 then raise exception 'staff_directory has % columns, expected 31', n; end if;
  select string_agg(p, ',' order by p) into priv
    from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege('authenticated', 'public.staff_directory', p);
  if priv is distinct from 'SELECT' then raise exception 'authenticated holds % on staff_directory, expected SELECT only', priv; end if;
  if has_table_privilege('anon', 'public.staff_directory', 'SELECT') then raise exception 'anon can read staff_directory'; end if;
end
$chk$;
