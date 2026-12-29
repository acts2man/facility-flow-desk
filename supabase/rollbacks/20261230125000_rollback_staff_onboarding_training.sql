-- Rollback of 20261230125000_staff_onboarding_training.sql (NOT in supabase/migrations on purpose).
-- Restores staff_directory to its 20261218134500 definition, removes the cron job, the guard, the functions and the tables.
-- WARNING: drops recorded onboarding / training data. Export it first.
begin;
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
                                              + floor(((now() at time zone 'America/Los_Angeles')::date - a.anchor_period_start)::numeric / 14)::int * 14 - 14
                                         from public.pay_cycle_setting a where a.id = 1)
                                and sa.service_date <=
                                      (select a.anchor_period_start
                                              + floor(((now() at time zone 'America/Los_Angeles')::date - a.anchor_period_start)::numeric / 14)::int * 14 + 13
                                         from public.pay_cycle_setting a where a.id = 1)))
            else true end;
do $$ begin
  if exists (select 1 from pg_namespace where nspname='cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'staff-onboarding-sync-daily';
  end if;
end $$;
drop trigger if exists trg_task_staff_onboarding_guard_ins on public.task;
drop trigger if exists trg_task_staff_onboarding_guard_upd on public.task;
drop function if exists public.staff_association_complete(uuid, uuid, date, text);
drop function if exists public.staff_health_record(uuid, text, date, date);
drop function if exists public.staff_hiring_save(uuid, jsonb);
drop function if exists public.staff_lic501_report();
drop function if exists public.staff_llc_training_status(uuid, uuid);
drop function if exists public.staff_onboarding_can_see(uuid);
drop function if exists public.staff_onboarding_close_tasks(text, uuid, text);
drop function if exists public.staff_onboarding_enabled();
drop function if exists public.staff_onboarding_get(uuid);
drop function if exists public.staff_onboarding_llc_ok(text);
drop function if exists public.staff_onboarding_make_task(text, uuid, uuid, text, text, text, text, date);
drop function if exists public.staff_onboarding_overseer_sees(uuid);
drop function if exists public.staff_onboarding_overview(uuid);
drop function if exists public.staff_onboarding_recipients(uuid, text);
drop function if exists public.staff_onboarding_recompute(uuid, text);
drop function if exists public.staff_onboarding_sync(boolean, date);
drop function if exists public.staff_onboarding_task_satisfied(text, uuid);
drop function if exists public.staff_training_add(uuid, text, text, text, date, numeric, text, text, uuid, text);
drop function if exists public.staff_training_rule(text);
drop function if exists public.staff_training_void(uuid, text);
drop function if exists public.staff_training_session_start(uuid, text, text, text, text, text, uuid);
drop function if exists public.staff_training_session_stop(uuid, text);
drop function if exists public.task_staff_onboarding_guard();
drop table if exists public.staff_training_session, public.staff_training_entry, public.staff_llc_onboarding, public.staff_home_association,
  public.staff_hiring_record, public.training_module cascade;
delete from public.overseer_rule where key = 'staff_onboarding_enabled';
commit;
