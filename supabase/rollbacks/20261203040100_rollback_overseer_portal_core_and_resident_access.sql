-- Rollback for PR A: 20261203040000_overseer_portal_core.sql and 20261203040100_overseer_portal_resident_access.sql.
-- Not a migration (kept outside supabase/migrations on purpose). Run the PR B rollbacks FIRST (they drop the policies and helpers
-- that call overseer_can_access_resident). No transaction statements in this file: run it inside your own transaction.
-- NOT undone by SQL: the private bucket 'walkthrough-photos' (Supabase blocks direct deletes on storage tables). Its policies are dropped,
-- so nobody can read or write it; remove the empty bucket in the dashboard if you want it gone.
-- DATA LOSS: drops every walkthrough, answer, repair record, urgent notice, the MAR audit and its failure log. Export first if any exist.

-- triggers
drop trigger if exists trg_task_walkthrough_item_guard on public.task;
drop trigger if exists trg_medication_audit_write on public.medication;
drop trigger if exists trg_medication_log_audit_write on public.medication_log;
drop trigger if exists trg_medication_audit_append_only on public.medication_audit;

-- policies on existing tables and on storage
do $r$
declare t text; c text;
begin
  foreach t in array array['resident_contact','resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record'] loop
    foreach c in array array['select','insert','update'] loop
      execute format('drop policy if exists %I on public.%I', t || '_overseer_' || c, t);
    end loop;
  end loop;
end $r$;
drop policy if exists walkthrough_photos_select on storage.objects;
drop policy if exists walkthrough_photos_insert on storage.objects;

-- functions (every overload by name)
do $r$
declare f record;
begin
  for f in
    select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in (
      'overseer__role','overseer__is_leadership','overseer__is_overseer','overseer__is_member','overseer__setting','overseer__today',
      'overseer__portal_open','overseer__week_start','overseer__thursday','overseer__my_homes','overseer__home_ok','overseer__practice_ok',
      'overseer__photo_ok','overseer__repair_owner','overseer__wt_json','overseer_portal_set_setting','overseer_practice_access_set',
      'overseer_portal_my_access','walkthrough_items_list','walkthrough_start','walkthrough_stamp_arrival','walkthrough_stamp_departure',
      'walkthrough_save_answers','walkthrough_get','walkthrough_list_for_home','walkthrough_submit','overseer_today','maintenance_members_list',
      'maintenance_member_add','maintenance_member_set_primary','maintenance_member_remove','maintenance_repair_list','maintenance_mark_on_it',
      'maintenance_take_over','maintenance_close_photo_setting','maintenance_close','overseer_find_it_not_found',
      'overseer_route_repair_to_home_admin','overseer_can_upload_photo','overseer_can_read_photo','overseer_repair_escalation_sweep',
      'task_walkthrough_item_guard','overseer_can_access_resident','medication_audit_write','medication_audit_append_only')
  loop
    execute 'drop function if exists ' || f.sig;
  end loop;
end $r$;

-- tables (children first)
drop table if exists public.overseer_urgent_outbox;
drop table if exists public.overseer_repair_state;
drop table if exists public.walkthrough_answer;
drop table if exists public.walkthrough;
drop table if exists public.walkthrough_item;
drop table if exists public.task_type_setting;
drop table if exists public.overseer_practice_access;
drop table if exists public.maintenance_group_member;
drop table if exists public.overseer_portal_settings;
drop table if exists public.medication_audit_failure;
drop table if exists public.medication_audit;
