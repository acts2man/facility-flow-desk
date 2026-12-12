-- Rollback for 20261212153500_admin_certificates_tables.sql. Apply by hand (owner); it is not in supabase/migrations on purpose.
-- Removes the two new facility columns, the seven admin_cert_* tables (every certificate, person, home link, session,
-- packet item, update and the settings row in them is DELETED) and the two functions. facility's old administrator_name /
-- administrator_contact columns and every other table are untouched. Take a CSV/SQL export of the admin_cert_* tables first if
-- any real data has been entered.
alter table public.facility drop column if exists administrator_on_record_cert_id;
alter table public.facility drop column if exists administrator_on_record_since;
drop table if exists public.admin_cert_update;
drop table if exists public.admin_cert_packet_item;
drop table if exists public.admin_cert_session;
drop table if exists public.admin_cert_home;
drop table if exists public.admin_cert_settings;
drop table if exists public.admin_certificate;
drop table if exists public.admin_cert_person;
drop function if exists public.admin_cert_update_stamp();
drop function if exists public.is_admin_cert_access();
notify pgrst, 'reload schema';
