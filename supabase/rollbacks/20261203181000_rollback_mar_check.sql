-- Rollback for the MAR check migration (S7). Not a migration (kept outside supabase/migrations on purpose).
-- Removes the new task guard, the functions, the helpers and the tables (mar_check_issue, mar_check_resident, mar_check, mar_check_item).
-- Alerts of type 'mar_check_urgent' that already exist are NOT deleted either (leave them to be resolved in the Alert Center).
-- Tasks of type 'mar_check_item' that already exist are NOT deleted (they are people's work); without the guard they behave as ordinary tasks.
drop trigger if exists trg_task_mar_check_item_guard on public.task;
drop function if exists public.task_mar_check_item_guard();
drop function if exists public.mar_check_get(uuid);
drop function if exists public.mar_check_home_residents(uuid);
drop function if exists public.mar_check_submit(uuid);
drop function if exists public.mar_check_save(uuid, jsonb);
drop function if exists public.mar_check_start(uuid, date, uuid);
drop function if exists public.mar_check_items_list();
drop function if exists public.overseer__mc_residents_json(uuid);
drop function if exists public.overseer__mc_hold_na_codes();
drop function if exists public.overseer__mc_notice_max();
drop function if exists public.overseer__mc_order_due(date, date);
drop function if exists public.overseer__mc_on_hold(uuid);
drop function if exists public.overseer__mc_sync_roster(public.mar_check);
drop function if exists public.overseer__mc_home_roster(uuid);
drop function if exists public.overseer__mc_parse_days(jsonb);
drop function if exists public.overseer__mc_days_status(integer);
drop function if exists public.overseer__mc_days_urgent(integer);
drop function if exists public.overseer__mc_days_limits();
drop function if exists public.overseer__mc_practice_residents();
drop function if exists public.overseer__mc_json(public.mar_check);
drop function if exists public.overseer__mar_check_gate(date, boolean);
drop table if exists public.mar_check_notice;
drop table if exists public.mar_check_issue;
drop table if exists public.mar_check_resident;
drop table if exists public.mar_check;
drop table if exists public.mar_check_item;
