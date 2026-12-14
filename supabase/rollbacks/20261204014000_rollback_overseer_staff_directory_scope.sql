-- Rollback for 20261204014000_overseer_staff_directory_scope.sql. Run by hand (owner) only; it is NOT a migration (it lives outside
-- supabase/migrations on purpose, so a merge never applies it).
-- Restores the two views to exactly the text they had before that migration:
--   staff_directory                  = 20261128175000_staff_directory_field_visibility.sql
--   staff_role_assignment_directory  = 20261126031049_rls_people_staff_pay.sql
-- Afterwards an Administrator Overseer reads every staff row and every role row again (the state read on live 2026-12-04).
-- No grant, owner or option is touched (CREATE OR REPLACE VIEW keeps them), and no table is touched. public.overseer_schedule_homes() is NOT dropped
-- on purpose: PR #1395's scheduling board needs it, and the migration only added what #1395 also adds (identical definition).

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

create or replace view public.staff_role_assignment_directory as
select id, staff_id, facility_id, staff_role, is_primary, status, legacy_base44_id, created_at, updated_at,
       (pay_rate is not null) as has_pay_rate
  from public.staff_role_assignment;

comment on view public.staff_directory is null;
comment on view public.staff_role_assignment_directory is null;

notify pgrst, 'reload schema';
