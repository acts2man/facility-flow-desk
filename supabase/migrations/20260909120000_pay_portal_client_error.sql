-- ============================================================================
-- pay_portal_client_error — what the pay page showed the payer, reported back.
--
-- WHY. Three payers in one week reported the hosted pay page failing. In every
-- case the office worked around it by hand and the cause was never found,
-- because a failure in the payer's BROWSER leaves no trace on our side: the
-- pay-portal logs show only requests that reached it, and Stripe Elements
-- renders its own errors inside its own iframe. This table is the trace.
--
-- WHAT IT HOLDS. One row per error the pay page (/pay/<token> or
-- /pay-pni/<token>) displayed to a payer, written by pay-portal's
-- `client_error` action: which link it was (when the token resolves), which
-- stage of the flow, the EXACT string the payer read, and Stripe's code where
-- there is one. Telemetry only — nothing reads this table to decide anything
-- about a payment, and the action that writes it never affects the flow.
--
-- PRIVACY (non-negotiable). No card numbers, bank numbers, names, emails,
-- addresses or any payer identity — there are no columns for them and none
-- must ever be added. The message text is stored as-is, truncated to 500
-- characters by pay-portal, and is never parsed for identity.
-- ============================================================================

create table if not exists public.pay_portal_client_error (
  id            uuid primary key default gen_random_uuid(),
  -- invoice_pay_link.id or pni_pay_link.id when the token resolved; NULL when
  -- it did not — an invalid token is itself a failure worth seeing.
  token_id      uuid null,
  invoice_id    uuid null,
  resident_id   uuid null,
  llc_id        text null,
  -- 'invoice' | 'pni'
  payable_type  text null,
  -- Where in the flow: 'load' | 'quote' | 'prepare' | 'confirm' |
  -- 'stripe_elements' | 'next_action' | 'receipt' | 'render' | 'unknown'
  stage         text not null,
  -- The EXACT string shown to the payer. Truncated to 500 chars, stored as-is.
  message       text not null,
  -- Stripe error code / decline_code where present. For 'render' rows this
  -- carries the exception's name and message instead, since the string the
  -- payer saw is generic and the exception is the useful part.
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

-- Service-role write, authenticated read — the same posture as pni_payment:
-- the browser never writes here directly (pay-portal does, with the service
-- key, after resolving and rate-limiting the report), and the billing office
-- needs to read it to see what payers are hitting.
alter table public.pay_portal_client_error enable row level security;
revoke all on public.pay_portal_client_error from anon, authenticated;
grant select on public.pay_portal_client_error to authenticated;

drop policy if exists pay_portal_client_error_authenticated_read on public.pay_portal_client_error;
create policy pay_portal_client_error_authenticated_read on public.pay_portal_client_error
  for select to authenticated using (true);
