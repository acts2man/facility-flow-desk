-- Rollback for 20261212180000_money_rpc_caller_gate. Puts the eighteen functions back exactly as read from live on
-- 2026-12-12: original names and bodies, EXECUTE for postgres, authenticated and service_role only (anon and PUBLIC none).
-- NOTE: rolling back RE-OPENS the hole - any signed-in login can again call these money functions. Use only to recover
-- from a broken deploy, and re-apply the migration (or an equivalent gate) as soon as possible.
-- Not a supabase/migrations file on purpose (it must never be picked up by the deploy).

-- B. Drop each wrapper and give the original its name and grants back.
drop function if exists public.edit_payment_amount(uuid, numeric, text);
alter function public.edit_payment_amount__impl(uuid, numeric, text) rename to edit_payment_amount;
grant execute on function public.edit_payment_amount(uuid, numeric, text) to authenticated, service_role;

drop function if exists public.unreconcile_deposit(uuid);
alter function public.unreconcile_deposit__impl(uuid) rename to unreconcile_deposit;
grant execute on function public.unreconcile_deposit(uuid) to authenticated, service_role;

drop function if exists public.reconcile_deposit_to_payment(uuid, uuid);
alter function public.reconcile_deposit_to_payment__impl(uuid, uuid) rename to reconcile_deposit_to_payment;
grant execute on function public.reconcile_deposit_to_payment(uuid, uuid) to authenticated, service_role;

drop function if exists public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]);
alter function public.reconcile_deposit_to_payments__impl(uuid, uuid[], uuid[]) rename to reconcile_deposit_to_payments;
grant execute on function public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]) to authenticated, service_role;

drop function if exists public.match_mastercare_remittance();
alter function public.match_mastercare_remittance__impl() rename to match_mastercare_remittance;
grant execute on function public.match_mastercare_remittance() to authenticated, service_role;

drop function if exists public.run_collections_automation();
alter function public.run_collections_automation__impl() rename to run_collections_automation;
grant execute on function public.run_collections_automation() to authenticated, service_role;

drop function if exists public.claim_invoice_number(text, integer);
alter function public.claim_invoice_number__impl(text, integer) rename to claim_invoice_number;
grant execute on function public.claim_invoice_number(text, integer) to authenticated, service_role;

drop function if exists public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text);
alter function public.claim_invoice_number__impl(uuid, uuid, date, uuid, uuid, uuid, date, date, text) rename to claim_invoice_number;
grant execute on function public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text) to authenticated, service_role;
-- the long overload's comment was set on the wrapper by the migration; restore the original text
comment on function public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text) is
  'Claims the next per-LLC invoice number ({CODE}-INV-{YYYY}-{NNNN}) and creates a status=draft accounting_invoice; returns jsonb {id, invoice_number, ...}. Replaces the deleted Base44 claimInvoiceNumber. Serialized by advisory lock and backstopped by the partial unique index accounting_invoice_llc_number_live_uq.';

-- A. Server-only functions: give authenticated its EXECUTE back.
grant execute on function public.apply_cash_allocation(uuid) to authenticated;
grant execute on function public.apply_cash_allocation_pni(uuid) to authenticated;
grant execute on function public.cascade_payment_to_oldest(uuid, boolean) to authenticated;
grant execute on function public.anchor_usage_based_next_invoice_date(uuid, date, boolean) to authenticated;
grant execute on function public.reconcile_billing_dates(date, text) to authenticated;
grant execute on function public.reconcile_billing_gaps(date, text, integer) to authenticated;
grant execute on function public.resolve_promises_to_pay(date, integer, boolean) to authenticated;
grant execute on function public.build_collections_worklist(date, boolean) to authenticated;
grant execute on function public.stage_mastercare_weekly_report(boolean) to authenticated;
grant execute on function public.record_portal_payment(jsonb, numeric, text, text, date, text, boolean) to authenticated;

drop function if exists public.money_rpc_caller_ok(text);

notify pgrst, 'reload schema';
