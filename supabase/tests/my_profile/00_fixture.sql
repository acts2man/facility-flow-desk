-- Columns the live staff / vendor tables have that the W-9 link fixture leaves out.
alter table public.staff add column if not exists status text default 'active';
alter table public.vendor add column if not exists is_active boolean default true;
