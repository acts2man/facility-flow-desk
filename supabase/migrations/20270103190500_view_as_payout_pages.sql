-- "View As" shows the per-login Payroll grants of the person being viewed.
-- my_payout_pages() answers for the real login only (auth.uid()), so while an
-- executive viewed as a granted login the menu showed the plain role menu.
-- payout_pages_for(user) gives the same answer for another login, and only to a
-- caller who may impersonate (_can_impersonate(), the start_impersonation gate).
-- It returns page names only, grants nothing and changes nothing.

create or replace function public.payout_pages_for(p_user uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with pages as (
    select g.page
      from public.payout_page_grant g
      join public.user_profile up on up.id = g.user_id
     where g.user_id = p_user
       and up.is_active is true
    union
    select x.page
      from public.payroll_full_grant f
      join public.user_profile up on up.id = f.user_id
     cross join (values ('maintenance'), ('payroll'), ('placement'), ('transportation')) as x(page)
     where f.user_id = p_user
       and up.is_active is true
  )
  select case
           when not coalesce(public._can_impersonate(), false) then '{}'::text[]
           else (select coalesce(array_agg(page order by page), '{}'::text[]) from pages)
         end;
$$;

revoke all on function public.payout_pages_for(uuid) from public, anon;
grant execute on function public.payout_pages_for(uuid) to authenticated, service_role;
