-- Fixture for the Possible correction confirm flow
-- (20261116235043_possible_correction_confirm_flow). Runs after
-- 06_error_review_behaviour.sql on the same throwaway cluster.
--
-- Supabase's auth.uid() reads the caller from request.jwt.claims. The local
-- cluster has no auth schema, so this adds the same function: the proofs set
-- the claim to act as a given person.
\set ON_ERROR_STOP on
set client_min_messages = warning;

-- Production has the anon role; the migration's grants name it.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid
$$;

-- 02_behaviour.sql deletes Nina's role row to prove the token seed is a
-- no-op without her account. Put her back as live has her: executive
-- director primary role + the operations token.
delete from public.functional_assignment where lower(user_email) = 'ninaj1984@gmail.com';
insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('ninaj1984@gmail.com', 'executive_director', '["operations"]'::jsonb);

-- An inactive account, to prove the fixer must be active.
insert into public.user_profile (id, email, first_name, last_name, role, is_active) values
  ('aaaaaaaa-0000-0000-0000-000000000021', 'gone@example.com', 'Gone', 'Away', 'user', false);
