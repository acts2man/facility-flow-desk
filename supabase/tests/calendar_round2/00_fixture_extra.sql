-- Extra live columns the round-2 migration reads (read live 2026-12-23), added to the round-1 fixture.
alter table public.facility add column if not exists address text;
alter table public.resident add column if not exists current_pcp_name text;
alter table public.resident add column if not exists pcp_address text;
alter table public.resident_transportation add column if not exists destination_address text;
