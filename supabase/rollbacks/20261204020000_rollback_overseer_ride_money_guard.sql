-- Rollback for 20261204020000_overseer_ride_money_guard.sql: removes the trigger and its function. Nothing else was changed.
drop trigger if exists trg_transport_ride_00_overseer_money_guard on public.resident_transportation;
drop function if exists public.overseer_transport_money_guard();
