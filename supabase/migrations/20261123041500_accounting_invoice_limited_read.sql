-- IT sees how an invoice is PROCESSED, not what it is WORTH.
--
-- Owner decision 2026-11-23: IT personnel should see invoice processing
-- status, delivery errors, scheduling information and technical diagnostics,
-- but not financial amounts by default.
--
-- WHAT WAS OPEN. 20261123034500 gated billing_profile and payer_alias reads
-- but deliberately left accounting_invoice's SELECT policy at `true`, because
-- /system-health is reachable by it_department and QueuedInvoiceFlush.jsx
-- displayed inv.total there. That question is now answered, so this closes it.
--
-- WHO ACTUALLY READS AN INVOICE FROM A SEAT THAT FAILS THE FINANCE GATE.
-- Measured by walking the import closure of all 20 routes the non-writing
-- seats reach plus their three role dashboards: exactly one page,
-- /system-health, through three widgets, needing these fields:
--   QueuedInvoiceFlush      -> id, number, resident_id, scheduled_send_at,
--                              delivery_email, delivery_status (its filter)
--   AutomationHealthMonitor -> id, number, scheduled_send_at, delivery_status
--   PayPortalClientErrors   -> id, number
-- /system-health is otherwise reached only by executive_director,
-- office_manager, compliance_manager and app_manager -- all four pass the
-- finance gate -- so the ONLY seat that loses anything here is it_department,
-- which is the point.
--
-- THE AMOUNT IS GATED INSIDE THE VIEW, NOT HIDDEN BY THE CLIENT. `total` is
-- `case when public.can_read_billing_data() then ai.total end`, so a finance
-- seat still gets the figure from this same view and IT gets NULL -- from the
-- database, on every path, including a hand-rolled PostgREST request. There is
-- no client branch to forget and nothing to bypass.
--
-- DELIBERATELY NOT IN THE VIEW, because each would hand back the amount or
-- more:
--   subtotal, tax, total(raw), balance, amount_paid, credits_applied,
--   write_offs_applied, stripe_link_amount  -- the amounts themselves
--   pdf_url            -- the rendered invoice shows every figure
--   stripe_payment_url -- a live payment link, worse than the figure
--   notes, void_reason, credit_reason, collections_hold_reason,
--   correction_note, soft_deleted_reason, legacy_import_notes -- free text
--                         that routinely quotes amounts and payer affairs
--   date, due_date, period_start, period_end -- billing terms; no widget
--                         reads them, so they stay out
-- delivery_email IS included: it is payer contact detail, but "No email" is
-- precisely the delivery fault IT is there to diagnose, and the widget
-- already renders it.

create or replace view public.accounting_invoice_operational
with (security_invoker = false) as
select
  ai.id,
  ai.resident_id,
  ai.facility_id,
  ai.number,
  ai.status,
  ai.invoice_type,
  -- delivery and processing diagnostics
  ai.delivery_status,
  ai.delivery_method,
  ai.delivery_email,
  ai.scheduled_send_at,
  ai.delivered_at,
  ai.delivered_by,
  ai.delivery_attempts,
  ai.last_delivery_error,
  ai.last_delivery_attempted_at,
  ai.resend_id,
  ai.portal_alert_sent,
  ai.portal_alert_sent_at,
  ai.stripe_payment_status,
  ai.is_soft_deleted,
  ai.created_at,
  ai.updated_at,
  -- The one money column, gated in the database. Finance reads the figure
  -- from this view exactly as before; everyone else reads NULL.
  case when public.can_read_billing_data() then ai.total end as total
from public.accounting_invoice ai;

comment on view public.accounting_invoice_operational is
  'Invoice processing/delivery diagnostics for seats that cannot read the base '
  'table (today: it_department). Carries no amount except total, which is NULL '
  'unless can_read_billing_data(). No pdf_url, no stripe_payment_url, no free- '
  'text reason or note column. Adding a column widens what every authenticated '
  'seat can read.';

revoke all on public.accounting_invoice_operational from public, anon;
grant select on public.accounting_invoice_operational to authenticated, service_role;

-- Narrow the base table's reads to the finance gate. Its three write policies
-- from 20261123033000 are left exactly as they are.
drop policy if exists accounting_invoice_select_authenticated on public.accounting_invoice;
create policy accounting_invoice_select_billing_reader
  on public.accounting_invoice
  for select to authenticated
  using (public.can_read_billing_data());
