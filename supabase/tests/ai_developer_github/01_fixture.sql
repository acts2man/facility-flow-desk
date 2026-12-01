-- Extra stand-ins for the GitHub handoff proofs (throwaway cluster only): the service role and the resident table.
create role service_role nologin bypassrls;
create table public.resident (id uuid primary key default gen_random_uuid(), first_name text, last_name text);
insert into public.resident (first_name, last_name) values ('Jane', 'Roe'), ('Walter', 'Whitfield'), ('Al', 'Li');
-- a second, unprotected ticket (dashboard wording) for the implementation path
insert into public.support_ticket (id, ticket_number, subject, description, category, page_context, ai_diagnosis) values
 ('22222222-2222-2222-2222-222222222222', 'TKT-02000', 'The dashboard tile order is wrong', 'Please sort the Occupancy tile first', 'dashboard', '{"role":"executive_director"}',
  '{"engineering":{"classification":"bug","module_id":"dashboard","protected_review":false,"clarifying_questions":[]}}');

-- Live attribution helper (migration 20261110013500): it maps the owner's id to the Executive Director seat and passes
-- every other id through. Its own migration self-checks against functions that do not exist on a throwaway cluster, so
-- the harness stubs the identity behaviour, the same way it stubs the tables above.
create or replace function public.effective_actor_uuid(p_uid uuid default null) returns uuid
language sql stable as $$ select coalesce(p_uid, auth.uid()) $$;
