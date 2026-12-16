-- Extra live objects 20261216223000 reads (stubs; names and shapes from live 2026-12-16).
create table public.collection_payment_plan (id uuid primary key default gen_random_uuid(), collection_case_id uuid, status text);
create function public.payment_plan_period_status(uuid, date) returns jsonb language sql as
  $$ select '{"met": false, "overdue_in_period": true}'::jsonb $$;
create function public.can_use_billing_money_tables() returns boolean language sql stable as
  $$ select coalesce(current_setting('test.money', true), '') = 'on' $$;
create function public.effective_actor_uuid(p_uid uuid default null) returns uuid language sql stable as $$ select p_uid $$;
create function public.collections_case_stood_down(p_case_id uuid, p_as_of date default null) returns boolean
  language sql as $$ select false $$;
grant execute on function public.collections_case_stood_down(uuid, date) to authenticated;
