-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Operations routing token — DATA step for the Error Found flow.
-- (repo: supabase/migrations/20260908120100_operations_routing_token.sql)
-- Adds the "operations" token to Nina Johnson's additional_roles. Her primary
-- role (executive_director) is untouched. Idempotent; fails loudly unless
-- exactly one active user holds the token afterwards.

begin;

update public.functional_assignment
   set additional_roles = coalesce(additional_roles, '[]'::jsonb) || '["operations"]'::jsonb,
       updated_at       = now()
 where lower(user_email) = 'ninaj1984@gmail.com'
   and not (coalesce(additional_roles, '[]'::jsonb) ? 'operations');

do $$
declare n int;
begin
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
