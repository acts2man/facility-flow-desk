-- Rollback for 20270103173000_med_bottle_read.sql (the log holds only counts of scans, no medical data).
drop function if exists public.med_bottle_read_start(uuid);
drop table if exists public.med_bottle_read;
drop function if exists public.bottle_scan_enabled();
delete from public.overseer_rule where key = 'bottle_scan_enabled';
