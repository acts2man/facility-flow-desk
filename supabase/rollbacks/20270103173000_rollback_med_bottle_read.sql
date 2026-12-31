-- Rollback for 20270103173000_med_bottle_read.sql (the log holds only counts of scans, no medical data).
drop function if exists public.med_bottle_read_start(uuid);
drop table if exists public.med_bottle_read;
