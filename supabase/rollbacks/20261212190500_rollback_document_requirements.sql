-- Rollback for 20261212190500_document_requirements.sql. Drops only what that migration created.
drop function if exists public.missing_staff_documents(uuid);
drop function if exists public.missing_resident_documents(uuid);
drop function if exists public.document_requirements_enabled();
delete from public.overseer_rule where key = 'document_requirements_enabled';
drop table if exists public.document_requirement;
drop function if exists public.document_requirement_stamp();
drop function if exists public.can_manage_document_requirements();
notify pgrst, 'reload schema';
