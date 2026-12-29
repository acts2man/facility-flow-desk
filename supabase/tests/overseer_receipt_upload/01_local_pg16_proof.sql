\set ON_ERROR_STOP 1
begin;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql as $$ select null::uuid $$;
do $$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon; create role authenticated; create role service_role; end if; end $$;
create table public.receipt_pending(id uuid primary key, status text);
create table public.support_ticket(id uuid, reporter_id uuid);
create function public.overseer_can_access_resident(text) returns boolean language sql as $$ select false $$;
create function public.care_home_task_photo_can_add(text) returns boolean language sql as $$ select false $$;
insert into receipt_pending values ('11111111-1111-1111-1111-111111111111','pending'),('22222222-2222-2222-2222-222222222222','approved'),('33333333-3333-3333-3333-333333333333','rejected');
\i supabase/migrations/20261225223100_overseer_receipt_upload.sql
select 'open pending' t, overseer_can_add_object('billing-documents','receipts/11111111-1111-1111-1111-111111111111/1-0.jpg') r
union all select 'rejected', overseer_can_add_object('billing-documents','receipts/33333333-3333-3333-3333-333333333333/1-0.jpg')
union all select 'approved (closed)', overseer_can_add_object('billing-documents','receipts/22222222-2222-2222-2222-222222222222/1-0.jpg')
union all select 'unknown id', overseer_can_add_object('billing-documents','receipts/44444444-4444-4444-4444-444444444444/1-0.jpg')
union all select 'other folder', overseer_can_add_object('billing-documents','invoices/11111111-1111-1111-1111-111111111111/a.pdf')
union all select 'nested path', overseer_can_add_object('billing-documents','receipts/11111111-1111-1111-1111-111111111111/x/a.jpg')
union all select 'other bucket unchanged', overseer_can_add_object('discharge-paperwork','x/a.pdf')
union all select 'walkthrough unchanged', overseer_can_add_object('walkthrough-photos','x/a.jpg');
\i supabase/rollbacks/20261225223100_rollback_overseer_receipt_upload.sql
select 'after rollback, open pending' t, overseer_can_add_object('billing-documents','receipts/11111111-1111-1111-1111-111111111111/1-0.jpg') r;
rollback;
