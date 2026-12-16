-- Rollback for 20261209044500_resident_pharmacy.sql. NOT in supabase/migrations on purpose (never auto-applied).
-- Destructive: drops the pharmacy list and every pharmacy choice recorded on residents. Back up first.
alter table public.resident drop constraint if exists resident_pharmacy_other_only_without_pharmacy;
alter table public.resident drop constraint if exists resident_pharmacy_other_name_not_blank;
drop index if exists public.resident_pharmacy_id_idx;
alter table public.resident drop column if exists pharmacy_other_email;
alter table public.resident drop column if exists pharmacy_other_fax;
alter table public.resident drop column if exists pharmacy_other_phone;
alter table public.resident drop column if exists pharmacy_other_address;
alter table public.resident drop column if exists pharmacy_other_name;
alter table public.resident drop column if exists pharmacy_id;
drop table if exists public.pharmacy;
drop function if exists public.can_manage_sensitive_resident_data();
