-- Rollback for 20261211140213_task_sweep_send_failure.sql. Removes the failure log (and the rows in it).
-- Deploy a sweep that no longer writes the table FIRST (or accept that it logs one insert error per failed email into its result and
-- carries on). Not part of supabase/migrations on purpose: it must never be applied by a merge.
drop table if exists public.task_sweep_send_failure;
