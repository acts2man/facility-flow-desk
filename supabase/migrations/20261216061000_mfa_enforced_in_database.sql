-- Second sign-in step (MFA) enforced in the database, not only on the screen.
--
-- Before this, the second factor was checked only by the browser (src/PreAuthBoot.jsx), and that check let the user
-- through on any error. A signed-in login that skipped the code screen (aal1 token: password only) could call the
-- Data API directly and read or write anything row security allowed it.
--
-- Read on live 2026-12-16: 17 active logins, all 17 have a verified authenticator factor and mfa_required = true;
-- the 8 inactive logins are all banned. So requiring aal2 for every signed-in request locks out nobody who can sign in
-- today: each active login already finishes the code step before the app loads.
--
-- Three parts, all fail closed:
--   1. public.mfa_request_gate(): the Data API (PostgREST) pre-request function. It runs before EVERY REST request,
--      table, view and RPC alike (SECURITY DEFINER functions included, which row security cannot reach). A request
--      running as role "authenticated" whose token is not aal2 is refused with 42501. anon (the public key, used by
--      the AI developer worker scripts and the sign-in page) and service_role (edge functions, cron) are not touched.
--   2. Restrictive policies "mfa_aal2_required" on storage.objects (the Storage API does not run the pre-request
--      function) and on the two tables in the realtime publication, communication_message and ticket_message
--      (Realtime evaluates row security, not the pre-request function).
--   3. public.session_is_aal2(): the yes/no those policies ask.
--
-- Nothing else changes: no table, column, grant or existing policy is altered, and no row is written.
-- service_role and postgres bypass row security and never run as "authenticated", so schedulers, edge functions using
-- the service key, and the billing engine are unaffected. Edge functions that forward the signed-in user's token
-- (createClient with the caller's Authorization header) carry that user's aal2 token.
--
-- The client change in the same PR (PreAuthBoot) sends any login without a verified factor to forced enrollment and
-- no longer lets the user in when the assurance check errors.
--
-- Rollback: supabase/rollbacks/20261216061000_rollback_mfa_enforced_in_database.sql

create or replace function public.session_is_aal2()
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal') = 'aal2',
    false
  );
$$;

comment on function public.session_is_aal2() is
  'True only when the request token says aal2 (second sign-in step done). Used by the mfa_aal2_required policies.';

create or replace function public.mfa_request_gate()
returns void
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  v_claims jsonb;
begin
  -- Only a signed-in user request is gated. anon and service_role pass unchanged.
  if current_user <> 'authenticated' then
    return;
  end if;

  begin
    v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  exception when others then
    v_claims := null;  -- unreadable claims: fall through and refuse
  end;

  if coalesce(v_claims ->> 'aal', '') = 'aal2' then
    return;
  end if;

  raise exception 'Second sign-in step required'
    using errcode = '42501',
          hint = 'Sign in again and enter the code from your authenticator app.';
end;
$$;

comment on function public.mfa_request_gate() is
  'PostgREST pre-request function (pgrst.db_pre_request): refuses any signed-in (authenticated) request whose token is not aal2.';

-- Invoker functions that read only request settings. The pre-request function runs as the request role, so all three
-- API roles must be able to execute it; it reveals nothing and changes nothing.
grant execute on function public.session_is_aal2() to anon, authenticated, service_role;
grant execute on function public.mfa_request_gate() to anon, authenticated, service_role;

-- Storage API and Realtime do not run the pre-request function: restrictive policies close those two paths.
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                 and policyname = 'mfa_aal2_required') then
    create policy mfa_aal2_required on storage.objects
      as restrictive for all to authenticated
      using ((select public.session_is_aal2()))
      with check ((select public.session_is_aal2()));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'communication_message'
                 and policyname = 'mfa_aal2_required') then
    create policy mfa_aal2_required on public.communication_message
      as restrictive for all to authenticated
      using ((select public.session_is_aal2()))
      with check ((select public.session_is_aal2()));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_message'
                 and policyname = 'mfa_aal2_required') then
    create policy mfa_aal2_required on public.ticket_message
      as restrictive for all to authenticated
      using ((select public.session_is_aal2()))
      with check ((select public.session_is_aal2()));
  end if;
end $$;

-- Register the gate for every Data API request, then tell PostgREST to reload its settings.
alter role authenticator set pgrst.db_pre_request = 'public.mfa_request_gate';
notify pgrst, 'reload config';
