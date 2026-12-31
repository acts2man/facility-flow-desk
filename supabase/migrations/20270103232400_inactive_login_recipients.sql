-- Internal staff email must never go to a login that is turned off.
-- Adds ONE read-only helper that the email sender (crm-send-messages) asks, for internal staff mail only.
-- "Inactive" = the matching user_profile has is_active not true, OR its Supabase Auth login is banned
-- (banned_until in the future). An address that also belongs to any ACTIVE login is never treated as inactive.
-- Creates no table, changes no policy, writes no row, touches no billing object.

create or replace function public.inactive_login_emails(p_emails text[])
returns setof text
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select distinct x.e
    from (select lower(btrim(v)) as e from unnest(coalesce(p_emails, '{}'::text[])) v) x
   where x.e <> ''
     and exists (
       select 1
         from public.user_profile up
         left join auth.users au on au.id = up.id
        where (lower(up.email) = x.e or lower(up.inbox_email) = x.e)
          and (up.is_active is not true or coalesce(au.banned_until > now(), false))
     )
     and not exists (
       select 1
         from public.user_profile up2
         left join auth.users au2 on au2.id = up2.id
        where (lower(up2.email) = x.e or lower(up2.inbox_email) = x.e)
          and up2.is_active is true
          and not coalesce(au2.banned_until > now(), false)
     );
$$;

revoke all on function public.inactive_login_emails(text[]) from public, anon, authenticated;
grant execute on function public.inactive_login_emails(text[]) to service_role;
comment on function public.inactive_login_emails(text[]) is
  'Which of these addresses belong only to an inactive or banned login. Service role only; used by crm-send-messages to refuse internal staff mail to them.';
