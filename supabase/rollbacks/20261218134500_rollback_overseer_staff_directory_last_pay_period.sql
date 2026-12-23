-- Rollback for 20261218134500_overseer_staff_directory_last_pay_period.sql: puts staff_directory back to its 20261204014000 definition
-- (overseer rule 3 = current pay period only). Not in supabase/migrations on purpose; run by hand only on the owner's go.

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

comment on view public.staff_directory is
  'Staff without pay columns for every non-pay seat. An Administrator Overseer (overseer_lock_applies) gets only staff at her homes (assigned, active role row, or on a shift there this pay period) and only name, role, status, aka names, phone, email. Migration 20261204014000.';
