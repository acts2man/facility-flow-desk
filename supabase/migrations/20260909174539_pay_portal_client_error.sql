-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists public.pay_portal_client_error (
  id            uuid primary key default gen_random_uuid(),
  token_id      uuid null,
  invoice_id    uuid null,
  resident_id   uuid null,
  llc_id        text null,
  payable_type  text null,
  stage         text not null,
  message       text not null,
  error_code    text null,
  user_agent    text null,
  created_at    timestamptz not null default now()
);

create index if not exists idx_pay_portal_client_error_created_at
  on public.pay_portal_client_error (created_at desc);

create index if not exists idx_pay_portal_client_error_llc_created_at
  on public.pay_portal_client_error (llc_id, created_at desc);

comment on table public.pay_portal_client_error is
  'One row per error the hosted pay page displayed to a payer, reported by the browser through pay-portal''s client_error action. Telemetry only: never read by payment logic. Holds stage, the exact message shown, and Stripe codes. NEVER holds card/bank numbers, names, emails, addresses or any payer identity — do not add columns for them. Service-role write, authenticated read.';

comment on column public.pay_portal_client_error.token_id is
  'invoice_pay_link.id or pni_pay_link.id when the reported token resolved. NULL when it did not; the row is still written because an invalid token is a failure the office needs to see.';

comment on column public.pay_portal_client_error.message is
  'The literal string the payer read, truncated to 500 characters. Stored as-is and never parsed for identity.';

comment on column public.pay_portal_client_error.error_code is
  'Stripe error code / decline_code where the error came from Stripe. For stage=render, the caught exception''s name and message.';

alter table public.pay_portal_client_error enable row level security;
revoke all on public.pay_portal_client_error from anon, authenticated;
grant select on public.pay_portal_client_error to authenticated;

drop policy if exists pay_portal_client_error_authenticated_read on public.pay_portal_client_error;
create policy pay_portal_client_error_authenticated_read on public.pay_portal_client_error
  for select to authenticated using (true);

notify pgrst, 'reload schema';
