-- Rollback for 20261204013100_overseer_hold_payer_reads.sql
drop function if exists public.overseer_resident_payer_profiles(uuid);
drop function if exists public.overseer_payer_aliases();
notify pgrst, 'reload schema';
