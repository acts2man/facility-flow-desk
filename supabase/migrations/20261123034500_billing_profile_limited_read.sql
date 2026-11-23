-- Billing reads: a limited-data interface, so a seat that cannot write billing
-- data also cannot read the sensitive parts of it.
--
-- WHAT WAS OPEN (measured on live 2026-11-23). After 20261123033000 the three
-- billing tables each carry one SELECT policy whose predicate is literally
-- `true`, so ANY signed-in login reads every column of every row. For
-- `billing_profile` that is 70 columns per resident, including:
--   rate_amount, rate_type, pay_terms, late_fee_amount
--   payer_email, billing_contact_name / _email / _phone
--   rate_exception_reason / _notes / _approved_by_user_id / _standard_rate
--   loa_document_url, loa_history, purchase_order_number, notes
-- A caregiver whose ONLY route is `/` reads all of it, because Dashboard.jsx
-- calls BillingProfile.list() in a useQuery above its `return <RoleDashboard>`
-- (line 232) and a React hook cannot be conditional.
--
-- WHY A VIEW AND NOT A COLUMN REVOKE. PostgREST issues `select *` for
-- `.list()`, so revoking a column breaks the whole read rather than trimming
-- it. The narrow answer is therefore a second, limited door: a view holding
-- only the columns the cross-seat readers actually use, with the base table's
-- own SELECT narrowed to the seats that may see the rest.
--
-- WHAT THE CROSS-SEAT READERS ACTUALLY NEED (measured, not assumed):
--   Dashboard.jsx        -> billing_type, status, resident_id, id,
--                           start_date, recoup_start_date, recoup_override
--                           (via calcRecuperativeStatus / calcRecuperativeDays)
--   SystemHealth.jsx     -> the same
--   pendingActivations.js-> resident_id, status, billing_active
-- Not one of them reads rate_amount or any contact / exception / LOA column.
-- So this change is behaviour-neutral for every seat: the authorized seats keep
-- the base table, and the two cross-seat pages keep every field they use.
--
-- SCOPE. `billing_profile` and `payer_alias` only.
--   * payer_alias: no route reachable by a non-writing seat reads it at all.
--     Verified by walking the import closure of all 20 routes those seats can
--     reach plus their three role dashboards (CaregiverPortal,
--     HomeDirectorDashboard, HomeAdminDashboard): zero billing reads.
--   * accounting_invoice is deliberately LEFT OPEN. `/system-health` is
--     reachable by it_department, and QueuedInvoiceFlush.jsx displays
--     `inv.total` there today. Narrowing invoice reads would blank a figure an
--     IT seat sees now, which is a product decision for the owner, not a
--     verified-safe change. Recorded in docs/agent/SECURITY_REVIEW_BACKLOG.md.

-- The read gate. A SEPARATE function from can_write_billing_data() so reads can
-- later be widened without touching who may write (the same reason
-- is_exec_projects_access() is separate from is_legal_exec()). Today it returns
-- exactly the writing seats, because no non-writing seat displays any
-- billing_profile or payer_alias field that is not in the view below.
create or replace function public.can_read_billing_data()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.can_write_billing_data();
$fn$;

comment on function public.can_read_billing_data() is
  'Read gate for billing_profile and payer_alias. Separate from '
  'can_write_billing_data() so reads can be widened independently. '
  'Non-writing seats read public.billing_profile_operational instead.';

revoke all on function public.can_read_billing_data() from public, anon;
grant execute on function public.can_read_billing_data() to authenticated, service_role;

-- The limited door. Deliberately NOT security_invoker: the view is the
-- interface a non-writing seat is allowed, so it must not inherit the base
-- table's narrowed policy. It exposes no amount, no contact, no exception, no
-- LOA document and no free text -- adding a column here widens what every
-- signed-in seat can read, so treat this list as the contract it is.
create or replace view public.billing_profile_operational
with (security_invoker = false) as
select
  bp.id,
  bp.resident_id,
  bp.status,
  bp.billing_active,
  bp.billing_type,
  bp.start_date,
  bp.recoup_start_date,
  bp.recoup_override,
  -- A pure column projection, with NO row filter. Dashboard.jsx's
  -- "missing billing profile" alert suppresses itself on any row with
  -- status = 'active', soft-deleted or not; filtering soft-deleted rows out
  -- here would raise alerts that do not exist today. is_soft_deleted is
  -- carried as a column instead, so the projection is behaviour-neutral and
  -- a consumer that wants to exclude them still can.
  bp.is_soft_deleted
from public.billing_profile bp;

comment on view public.billing_profile_operational is
  'Non-sensitive billing-profile fields for seats that cannot read the base '
  'table: recuperative-alert inputs and "has an active profile" checks only. '
  'No rate, contact, exception, LOA or note column. Adding a column widens '
  'what every authenticated seat can read.';

revoke all on public.billing_profile_operational from public, anon;
grant select on public.billing_profile_operational to authenticated, service_role;

-- Narrow the base tables' reads. The write policies from 20261123033000 are
-- left exactly as they are.
do $policies$
declare
  t text;
begin
  foreach t in array array['billing_profile', 'payer_alias']
  loop
    execute format('drop policy if exists %I_select_authenticated on public.%I', t, t);
    execute format(
      'create policy %I_select_billing_reader on public.%I '
      'for select to authenticated using (public.can_read_billing_data())',
      t, t);
  end loop;
end
$policies$;
