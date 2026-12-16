-- Rollback for 20261128175000_staff_directory_field_visibility.sql. NOT in supabase/migrations on purpose (a merge must never apply it).
-- Puts staff_directory back to the plain projection measured on live 2026-11-28 (md5 of pg_get_viewdef 8dd24d1b4615ff40529b4a0eeb832270) and
-- removes the five seat tests. REOPENING exposes notes, do-not-rehire details, email-bounce details and tax-ID type to every signed-in
-- login again: tell the owner first. Owner and ACL are untouched (CREATE OR REPLACE keeps them). The view must be replaced BEFORE the
-- functions it calls are dropped.
create or replace view public.staff_directory as
select id, first_name, last_name, role, assigned_facility_id, status, pto_eligible, tax_id_type,
       contact_email, contact_phone, profile_image_url, notes, legacy_base44_id, created_at, updated_at, aka_names,
       needs_facility_assignment, esign_consent_at,
       do_not_rehire, do_not_rehire_reason, do_not_rehire_by, do_not_rehire_at,
       email_bounced_at, email_bounce_reason, email_bounce_detail, email_bounce_count, email_last_bounce_at, email_delivery_delayed_at,
       (pay_rate is not null)                                   as has_pay_rate,
       (coalesce(btrim(payment_method::text), '') <> '')        as has_payment_method,
       (coalesce(btrim(tax_id_last4::text), '') <> '')          as has_tax_id
  from public.staff;

drop function if exists public.can_see_staff_tax_id_type();
drop function if exists public.can_see_staff_notes();
drop function if exists public.can_see_staff_dnr_flag();
drop function if exists public.can_see_staff_dnr_detail();
drop function if exists public.can_see_staff_email_bounce();
