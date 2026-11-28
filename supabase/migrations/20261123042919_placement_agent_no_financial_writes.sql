-- A placement agent may read billing status, not change money.
--
-- Owner decision 2026-11-23: placement agents should not modify invoices,
-- payments, credit memos, payment allocations, deposit applications,
-- intercompany transfers or other financial transactions merely because they
-- can open a resident.
--
-- WHAT THEY COULD DO. ResidentDetail.jsx renders <TabsTrigger value="billing">
-- with NO role gate (line 479), and a placement agent's route list includes
-- /residents/:id. Walking the import closure of its 27 route components gives
-- 30 files that write financial data from that seat, among them:
--   AdjustInvoiceDialog, CreditMemoDialog, PostPaymentSplitDialog,
--   EditPaymentDialog, InvoiceFormDialog, CreateLegacyInvoiceDialog,
--   InvoiceDeliveryActions, InvoiceList, PaymentHistory,
--   applyDepositAcrossInvoices, autoApplyFunds, intercompanyTransfer,
--   ResidentCollectionsTab, syncCollectionBalanceFromInvoices
-- So: adjust an invoice, raise a credit memo, split a payment, apply a
-- deposit, post an intercompany transfer -- not merely edit a rate.
--
-- WHAT THEY LEGITIMATELY NEED, measured: a READ. Pipeline.jsx reads
-- billing_profile.billing_setup_complete / status to show whether activation
-- is finished (lines 289, 458), and /agent-metrics reads placement figures.
-- Nothing more: placement_agent does NOT reach /activation/:residentId or
-- /pending-activations at all -- only resident_services_coordinator runs the
-- activation wizard and accounting_manager sees the pending list. So there is
-- NO narrow billing-setup write that needs a separately authorized operation.
-- That was the open question; the answer is that none is required.
--
-- HOW READS ARE PRESERVED. can_read_billing_data() was created by
-- 20261123034500 as a SEPARATE function precisely so reads could move
-- independently of writes. Until now it delegated to can_write_billing_data().
-- It now carries its OWN list, which still includes placement_agent, so every
-- read in the product is byte-for-byte unchanged -- including Pipeline's,
-- which still reads the base table. Only the WRITE list loses the seat.

-- ---------------------------------------------------------------- the reads
-- Today's membership, frozen as its own list. Changing who may write no
-- longer changes who may read.
create or replace function public.can_read_billing_data()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator', 'placement_agent'))
     );
$fn$;

comment on function public.can_read_billing_data() is
  'Read gate for billing_profile, payer_alias and accounting_invoice. Keeps '
  'placement_agent, which needs billing_setup_complete on the pipeline board. '
  'Deliberately a separate list from can_write_billing_data().';

revoke all on function public.can_read_billing_data() from public, anon;
grant execute on function public.can_read_billing_data() to authenticated, service_role;

-- --------------------------------------------------------------- the writes
-- Identical to the live body with 'placement_agent' removed. Nothing else
-- changes: has_finance_access() is still the first arm, so a placement agent
-- who also holds the accounting department keeps write access by that route,
-- exactly as any other seat does.
create or replace function public.can_write_billing_data()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  -- The established finance predicate, not re-implemented.
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator'))
     );
$fn$;

comment on function public.can_write_billing_data() is
  'Write gate for the billing and payment tables. placement_agent was removed '
  '2026-11-23 by owner decision: it may read billing status but not change '
  'money. Reads use can_read_billing_data(), which still includes it.';

revoke all on function public.can_write_billing_data() from public, anon;
grant execute on function public.can_write_billing_data() to authenticated, service_role;

-- ------------------------------------- the financial tables RLS forgot
-- Measured on live 2026-11-23: each of these carried ONE policy, FOR ALL,
-- predicate literally `true`, so any signed-in login could create, alter or
-- delete a payment -- the table the "1 AccountingPayment row = 1 invoice"
-- architecture rests on (4,303 rows), its line items (2,628) and the
-- collections records (484).
--
-- READS ARE PRESERVED EXACTLY (`using (true)`): 44 files read these and
-- restricting them is a separate decision. Only writes are gated, which is
-- what the owner decided.
do $policies$
declare
  t text;
begin
  foreach t in array array['accounting_payment', 'invoice_line_item',
                           'collection_case', 'collection_effort']
  loop
    execute format('drop policy if exists authenticated_all on public.%I', t);
    execute format(
      'create policy %I_select_authenticated on public.%I '
      'for select to authenticated using (true)', t, t);
    execute format(
      'create policy %I_insert_billing_writer on public.%I '
      'for insert to authenticated with check (public.can_write_billing_data())', t, t);
    execute format(
      'create policy %I_update_billing_writer on public.%I '
      'for update to authenticated using (public.can_write_billing_data()) '
      'with check (public.can_write_billing_data())', t, t);
    execute format(
      'create policy %I_delete_billing_writer on public.%I '
      'for delete to authenticated using (public.can_write_billing_data())', t, t);
  end loop;
end
$policies$;

-- intercompany_transfer had RLS DISABLED ENTIRELY and no policy at all, while
-- `authenticated` held SELECT/INSERT/UPDATE/DELETE on its 100 rows. Enabling
-- RLS with an open SELECT keeps every existing read working and puts the
-- writes behind the same gate. anon has no grant and gains none.
alter table public.intercompany_transfer enable row level security;

drop policy if exists intercompany_transfer_select_authenticated on public.intercompany_transfer;
create policy intercompany_transfer_select_authenticated
  on public.intercompany_transfer for select to authenticated using (true);

drop policy if exists intercompany_transfer_insert_billing_writer on public.intercompany_transfer;
create policy intercompany_transfer_insert_billing_writer
  on public.intercompany_transfer for insert to authenticated
  with check (public.can_write_billing_data());

drop policy if exists intercompany_transfer_update_billing_writer on public.intercompany_transfer;
create policy intercompany_transfer_update_billing_writer
  on public.intercompany_transfer for update to authenticated
  using (public.can_write_billing_data()) with check (public.can_write_billing_data());

drop policy if exists intercompany_transfer_delete_billing_writer on public.intercompany_transfer;
create policy intercompany_transfer_delete_billing_writer
  on public.intercompany_transfer for delete to authenticated
  using (public.can_write_billing_data());
