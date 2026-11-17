-- Stand-ins for support tables (throwaway cluster only). Columns match production.
create table public.support_ticket (
  id uuid primary key default gen_random_uuid(), ticket_number text, subject text, description text, category text, status text default 'open',
  priority text default 'normal', reporter_name text, page_context jsonb, ai_diagnosis jsonb, first_response_at timestamptz, created_at timestamptz default now());
create table public.ticket_message (
  id uuid primary key default gen_random_uuid(), ticket_id uuid references public.support_ticket(id) on delete cascade, author_kind text, kind text default 'message',
  is_internal boolean default false, body text, author_name text, author_email text, metadata jsonb, created_at timestamptz default now());
grant select on public.support_ticket, public.ticket_message to authenticated;
insert into public.support_ticket (id, ticket_number, subject, description, category, page_context, ai_diagnosis) values
 ('11111111-1111-1111-1111-111111111111', 'TKT-01061', 'Right now we are only able to select the cash not deposited box for invoice payments not for PNI fyi',
  'Resident Jane Roe SSN 123-45-6789 call 916-555-0142 or jane@example.com acct 123456789012', 'billing_invoicing',
  '{"role":"executive_director","referrerPath":null}',
  '{"confidence":"high","proposed_fix_type":"reply_only","root_cause":"x","evidence":"y","engineering":{"classification":"missing_feature","module_id":"billing_invoicing","protected_review":true,"clarifying_questions":["Which PNI screen?"]}}');
insert into public.ticket_message (ticket_id, author_kind, body) values ('11111111-1111-1111-1111-111111111111', 'user', 'Call me at (916) 555-0199');

-- The production lifecycle trigger: only a reply the reporter can SEE counts as the first response
-- (supabase/migrations/20260714053354_first_response_excludes_internal_notes.sql). Mirrored here so the Stage C proofs
-- exercise the same rule the live table does.
create or replace function public.stamp_first_response() returns trigger language plpgsql as $fn$
begin
  if NEW.author_kind in ('staff','ai') and NEW.is_internal = false then
    update public.support_ticket set first_response_at = now() where id = NEW.ticket_id and first_response_at is null;
  end if;
  return NEW;
end $fn$;
create trigger trg_ticket_message_first_response after insert on public.ticket_message
  for each row execute function public.stamp_first_response();
