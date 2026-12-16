-- Rollback for 20261216061000_mfa_enforced_in_database.sql. Not a migration: run by hand only on the owner's go.
-- Returns the database to browser-only MFA checking. Order matters: unregister the gate before dropping it,
-- or every Data API request fails while PostgREST looks for a function that no longer exists.

alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';

drop policy if exists mfa_aal2_required on storage.objects;
drop policy if exists mfa_aal2_required on public.communication_message;
drop policy if exists mfa_aal2_required on public.ticket_message;

drop function if exists public.mfa_request_gate();
drop function if exists public.session_is_aal2();
