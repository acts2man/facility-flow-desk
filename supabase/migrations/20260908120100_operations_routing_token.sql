-- Operations routing token — DATA step for the Error Found flow.
--
-- Error Found tasks route to whoever holds the "operations" token on
-- functional_assignment (assigned_role OR additional_roles). Operations is
-- Nina Johnson, whose PRIMARY functional role is executive_director and must
-- stay that way (it is what grants her access). The token is therefore added
-- to her additional_roles, which grants nothing on its own — it is a routing
-- address, read by src/lib/taskErrorFound.js (OPERATIONS_ROLE).
--
-- When the Operations position changes hands this is a data change on Admin
-- Users → Additional Roles (remove from one person, add to the next). No code
-- changes. See docs/TASK_ERROR_FOUND_ROUTING.md.
--
-- Idempotent: re-running adds nothing if the token is already present. The
-- healthy state is EXACTLY ONE active holder; the Tasks page and System Health
-- both warn on zero or on two or more.

begin;

update public.functional_assignment
   set additional_roles = coalesce(additional_roles, '[]'::jsonb) || '["operations"]'::jsonb,
       updated_at       = now()
 where lower(user_email) = 'ninaj1984@gmail.com'
   and not (coalesce(additional_roles, '[]'::jsonb) ? 'operations');

-- Fail loudly if the seat did not resolve to exactly one active holder — a
-- routing target that points at nobody must never ship silently.
--
-- The check is scoped to a database that HAS the Operations account. A
-- Supabase preview branch (and any other fresh environment) is built from
-- migrations + seed and carries no user rows at all, so there is no seat to
-- verify there; raising would only turn the preview check red for a reason
-- that has nothing to do with production. On production the row exists and
-- the guard is enforced exactly as written.
do $$
declare n int;
begin
  if not exists (
    select 1 from public.functional_assignment where lower(user_email) = 'ninaj1984@gmail.com'
  ) then
    raise notice 'operations routing token: no Operations account in this database — nothing to verify (expected on a preview branch)';
    return;
  end if;

  select count(*) into n
    from public.functional_assignment fa
    join public.user_profile up on lower(up.email) = lower(fa.user_email)
   where up.is_active = true
     and (fa.assigned_role = 'operations' or coalesce(fa.additional_roles, '[]'::jsonb) ? 'operations');
  if n <> 1 then
    raise exception 'operations routing token must be held by exactly one active user, found %', n;
  end if;
end $$;

commit;
