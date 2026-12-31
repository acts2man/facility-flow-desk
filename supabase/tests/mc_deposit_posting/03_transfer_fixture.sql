-- Stand-ins for the objects migration 20270103203100 (wrong-company MasterCare deposit -> intercompany transfer)
-- reads or writes, loaded after 02_checks.sql and before that migration. Columns follow live (read 2026-12-31) for the
-- ones the migration touches. Nothing here runs on live. Names are made up.
create table llc (llc_id text primary key, name text);
insert into llc values ('LLC-A', 'Alpha Care LLC'), ('LLC-B', 'Beta Care LLC');
create table bank_account (id uuid primary key default gen_random_uuid(), llc_id text, last_four text,
  active boolean default true, account_name text);
insert into bank_account (id, llc_id, last_four) values
 ('00000000-0000-0000-0000-0000000ba00a', 'LLC-A', '1111'),
 ('00000000-0000-0000-0000-0000000ba00b', 'LLC-B', '2222');
create table intercompany_reason (id uuid primary key default gen_random_uuid(), label text);
insert into intercompany_reason (label) values ('Payer sent payment to wrong LLC'), ('Internal deposit error (our mistake)');
create table intercompany_transfer (id uuid primary key default gen_random_uuid(), from_llc_id text, to_llc_id text,
  resident_id uuid, invoice_id uuid, amount numeric, expected_by date, reference text, reason text,
  status text default 'pending', payment_method text default 'intercompany', confirmed_payment_id uuid,
  created_at timestamptz default now(), created_by_email text, reason_id uuid, from_bank_account_id uuid,
  to_bank_account_id uuid, check_deposit_id uuid);
create table task (id uuid primary key default gen_random_uuid(), title text, description text,
  acceptance_criteria text not null, due_date date, priority text, source text, task_type text, assigned_to uuid,
  assigned_by uuid, reviewer_id uuid, status text, source_entity_type text, source_entity_id uuid, department text,
  last_activity_at timestamptz);
create table task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text,
  to_status text, actor_id uuid, detail text);
create function intercompany_send_assignee() returns uuid language sql stable as
  $$ select '00000000-0000-0000-0000-0000000000f9'::uuid $$;
