-- Administrator Overseer: the staff directory shows her ONLY the people at HER homes, and only name, phone and email.
--
-- OWNER RULE (2026-12-03): on the overseer's Staff tab she sees name, phone and email for the staff associated with HER homes, and
-- nobody else's. Pay and every other money column stay hidden from her. View only.
--
-- BEFORE (read live 2026-12-04, as the overseer Kristine Griffis, rolled back): `staff_directory` returned ALL 178 staff rows and 31
-- columns to her (86 emails, 82 phones, photo, e-sign date, old ids, "has a pay rate" yes/no flags), and
-- `staff_role_assignment_directory` returned all 202 role rows (who works at which home, job title, "has a pay rate" yes/no). Both views
-- run with their owner's rights (that is why a non-pay seat can read them at all), so row security on `staff` never applied to her.
--
-- WHAT THIS CHANGES: two existing views, both with CREATE OR REPLACE (same 31 / 10 columns, same order, same types, same owner, same
-- grants, same absence of security_invoker), plus the one wrapper function named below. No table, policy, trigger or grant on an existing object
-- is created or changed.
--
--   public.staff_directory
--     ROWS    A login that public.overseer_lock_applies() says is an overseer (any functional_assignment row whose role is home_overseer,
--             active or not: the same fail-closed test every other overseer lock uses) gets only the staff who are at one of her homes:
--               1. assigned to one of her homes (staff.assigned_facility_id), OR
--               2. holding an ACTIVE role row at one of her homes (staff_role_assignment), OR
--               3. scheduled at one of her homes on a shift dated inside the CURRENT PAY PERIOD (schedule_assignment; the period is the
--                  same arithmetic public.get_pay_period(today, Pacific) does, written inline: get_pay_period() is SECURITY INVOKER and
--                  reads pay_cycle_setting, which an overseer cannot read until PR #1395's policy lands, so calling it from this view would
--                  return her an empty period and rule 3 would silently match nobody; the first run of this proof showed exactly that, and the
--                  proof now also checks the inline formula equals get_pay_period() for 121 dates). Rule 3 is there so the view-only
--                  scheduling board (PR #1395) can still show the name of a floater who works a shift at her home; without it that shift
--                  would read "Unassigned". Owner chose it 2026-12-04. It adds nobody who is not on a shift at her home this period.
--             HER HOMES come from the ONE central function public.overseer__my_homes() that every other overseer policy already uses,
--             reached through public.overseer_schedule_homes() (see "THE ONE FUNCTION THIS FILE ADDS"). The 7-day grace for a home she was
--             moved off is NOT BUILT YET: it will be added inside overseer__my_homes() and every user of it, this view included, inherits it.
--     COLUMNS For her only: id, first_name, last_name, role, status, aka_names, contact_email, contact_phone, and assigned_facility_id
--             ONLY when it is one of her own homes (so the Staff tab can place a person under the right home; another home's id is blank).
--             Everything else is NULL: photo, notes, old ids, created / updated, PTO flag, needs-assignment flag, e-sign date, tax-ID type,
--             do-not-rehire fields, e-mail bounce fields, and the three yes/no pay flags (has_pay_rate, has_payment_method, has_tax_id).
--             The six columns the scheduling board reads (id, first_name, last_name, aka_names, role, status) are all kept.
--
--   public.staff_role_assignment_directory
--     ROWS    For her only: ACTIVE role rows at her own homes.
--     COLUMNS For her only: id, staff_id, facility_id, staff_role, is_primary, status. legacy_base44_id, created_at, updated_at and
--             has_pay_rate are NULL.
--
-- EVERY OTHER LOGIN is unchanged: for anyone who is not locked as an overseer the CASE takes its old branch for every column and every
-- row, so the rows, the columns, the values and the privileges are byte-for-byte what they were. The pay seats (app manager, executive
-- director, office manager) never read these views (src/lib/staffTables.js sends them to the real tables). service_role has no auth.uid(),
-- so it is not locked either. The proof (supabase/tests/overseer_staff_view) compares rows, columns and a checksum of every value per
-- seat before and after.
--
-- THE ONE FUNCTION THIS FILE ADDS: public.overseer_schedule_homes() uuid[]. A view that is not security_invoker still calls its functions as the
-- SIGNED-IN user, and overseer__my_homes() / overseer__is_overseer() are (deliberately) not executable by signed-in users: a first run of
-- this proof failed with 42501 "permission denied for function overseer__my_homes". PR #1395 hit the same wall and added exactly this
-- wrapper. It is reused, not copied: the definition below is BYTE-FOR-BYTE the one in #1395's 20261204011000_overseer_schedule_read.sql, so
-- whichever of the two PRs merges first creates it and the other's CREATE OR REPLACE changes nothing (one function ever exists). It returns the
-- caller's own homes (through overseer__my_homes()) only when her primary role is home_overseer, otherwise an empty array. It takes no argument,
-- answers only about auth.uid(), PUBLIC and anon cannot run it. The rollback below deliberately does NOT drop it (#1395 needs it).
--
-- WHY THE VIEW AND NOT A NEW POLICY: the overseer has no policy on `staff` and must not get one (the table carries pay). She reads these
-- two views, the same shape as billing_profile_operational: owner-rights views that decide per caller. They are deliberately NOT
-- security_invoker (the base-table policy would then return her nothing, and every non-pay seat would lose its directory).
--
-- NOT BUILT HERE: the 7-day grace (add it to public.overseer__my_homes(); staff inherit it); a click-through from a staff row;
-- any change to the real tables or to the editor views.
--
-- ORDER: no dependency on an unmerged PR (it merges before or after #1395, see above). Needs overseer_lock_applies(), overseer__my_homes() and
-- overseer__is_overseer() (on main since 20261203040000 / 20261203155500), pay_cycle_setting, get_pay_period() (only to document the formula) and schedule_assignment (old). STAMP: above the live ledger max (20261203172000, read 2026-12-04) and
-- above the hold / transport migration (20261204013100); re-check the ledger right before merge.
-- ROLLBACK: supabase/rollbacks/20261204014000_rollback_overseer_staff_directory_scope.sql
-- PROOF:    supabase/tests/overseer_staff_view/assemble_proof.sh (one rolled-back batch on live; ends in RAISE EXCEPTION)

create or replace function public.overseer_schedule_homes()
returns uuid[]
language sql
stable
security definer
set search_path to 'public'
as $$
  select case when public.overseer__is_overseer()
              then coalesce(array(select public.overseer__my_homes()), '{}'::uuid[])
              else '{}'::uuid[] end
$$;

revoke all on function public.overseer_schedule_homes() from public, anon;
grant execute on function public.overseer_schedule_homes() to authenticated, service_role;

create or replace view public.staff_directory as
select s.id, s.first_name, s.last_name, s.role,
       case when (select public.overseer_lock_applies())
            then case when s.assigned_facility_id = any ((select public.overseer_schedule_homes())::uuid[])
                      then s.assigned_facility_id end
            else s.assigned_facility_id end                                                          as assigned_facility_id,
       s.status,
       case when (select public.overseer_lock_applies()) then null else s.pto_eligible end           as pto_eligible,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_tax_id_type()) then s.tax_id_type end                  as tax_id_type,
       s.contact_email, s.contact_phone,
       case when (select public.overseer_lock_applies()) then null else s.profile_image_url end      as profile_image_url,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_notes()) then s.notes end                              as notes,
       case when (select public.overseer_lock_applies()) then null else s.legacy_base44_id end       as legacy_base44_id,
       case when (select public.overseer_lock_applies()) then null else s.created_at end             as created_at,
       case when (select public.overseer_lock_applies()) then null else s.updated_at end             as updated_at,
       s.aka_names,
       case when (select public.overseer_lock_applies()) then null else s.needs_facility_assignment end as needs_facility_assignment,
       case when (select public.overseer_lock_applies()) then null else s.esign_consent_at end       as esign_consent_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_flag()) then s.do_not_rehire end                   as do_not_rehire,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_detail()) then s.do_not_rehire_reason end          as do_not_rehire_reason,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_detail()) then s.do_not_rehire_by end              as do_not_rehire_by,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_dnr_detail()) then s.do_not_rehire_at end              as do_not_rehire_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounced_at end            as email_bounced_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounce_reason end         as email_bounce_reason,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounce_detail end         as email_bounce_detail,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_bounce_count end          as email_bounce_count,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_last_bounce_at end        as email_last_bounce_at,
       case when (select public.overseer_lock_applies()) then null
            when (select public.can_see_staff_email_bounce()) then s.email_delivery_delayed_at end   as email_delivery_delayed_at,
       case when (select public.overseer_lock_applies()) then null else (s.pay_rate is not null) end as has_pay_rate,
       case when (select public.overseer_lock_applies()) then null
            else (coalesce(btrim(s.payment_method::text), '') <> '') end                             as has_payment_method,
       case when (select public.overseer_lock_applies()) then null
            else (coalesce(btrim(s.tax_id_last4::text), '') <> '') end                               as has_tax_id
  from public.staff s
 where case when (select public.overseer_lock_applies())
            then (   s.assigned_facility_id = any ((select public.overseer_schedule_homes())::uuid[])
                  or exists (select 1
                               from public.staff_role_assignment r
                              where r.staff_id = s.id
                                and r.status = 'active'
                                and r.facility_id = any ((select public.overseer_schedule_homes())::uuid[]))
                  or exists (select 1
                               from public.schedule_assignment sa
                              where sa.staff_id = s.id
                                and sa.facility_id = any ((select public.overseer_schedule_homes())::uuid[])
                                and sa.service_date >=
                                      (select a.anchor_period_start
                                              + floor(((now() at time zone 'America/Los_Angeles')::date - a.anchor_period_start)::numeric / 14)::int * 14
                                         from public.pay_cycle_setting a where a.id = 1)
                                and sa.service_date <=
                                      (select a.anchor_period_start
                                              + floor(((now() at time zone 'America/Los_Angeles')::date - a.anchor_period_start)::numeric / 14)::int * 14 + 13
                                         from public.pay_cycle_setting a where a.id = 1)))
            else true end;

create or replace view public.staff_role_assignment_directory as
select r.id, r.staff_id, r.facility_id, r.staff_role, r.is_primary, r.status,
       case when (select public.overseer_lock_applies()) then null else r.legacy_base44_id end       as legacy_base44_id,
       case when (select public.overseer_lock_applies()) then null else r.created_at end             as created_at,
       case when (select public.overseer_lock_applies()) then null else r.updated_at end             as updated_at,
       case when (select public.overseer_lock_applies()) then null else (r.pay_rate is not null) end as has_pay_rate
  from public.staff_role_assignment r
 where case when (select public.overseer_lock_applies())
            then (r.status = 'active'
                  and r.facility_id = any ((select public.overseer_schedule_homes())::uuid[]))
            else true end;

comment on view public.staff_directory is
  'Staff without pay columns for every non-pay seat. An Administrator Overseer (overseer_lock_applies) gets only staff at her homes (assigned, active role row, or on a shift there this pay period) and only name, role, status, aka names, phone, email. Migration 20261204014000.';
comment on view public.staff_role_assignment_directory is
  'Role rows without pay columns for every non-pay seat. An Administrator Overseer gets only active rows at her own homes, without old ids, timestamps or the pay flag. Migration 20261204014000.';

notify pgrst, 'reload schema';
