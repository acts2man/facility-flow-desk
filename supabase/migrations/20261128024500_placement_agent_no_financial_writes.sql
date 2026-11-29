-- A placement agent may read billing status, not change money.
--
-- Owner decision 2026-11-23: placement agents should not modify invoices, payments, credit memos, payment
-- allocations, deposit applications, intercompany transfers or other financial transactions merely because they
-- can open a resident.
--
-- RE-SCOPED 2026-11-28 (owner decision: draft PR #1240 OWNS the money / billing tables it covers).
-- This file used to be stamped 20261123042919 and also rewrote the policies on accounting_payment, invoice_line_item,
-- collection_case, collection_effort and intercompany_transfer. It no longer touches ANY table, policy, grant or row
-- security setting, for these reasons (tags: [V] read from live 2026-11-28, [I] inferred):
--   * accounting_payment, invoice_line_item, collection_case, collection_effort: #1240
--     (20261128010000_rls_close_money_billing_tables.sql) creates policies with the SAME names this file used
--     (invoice_line_item_select/insert/update/delete_*, accounting_payment_select_authenticated), and a second set
--     on the other tables. Whichever applied second would fail with 42710 (duplicate policy) or leave two competing
--     policy sets that #1240's own self-check rejects. #1240 owns them. [V: both files read]
--   * intercompany_transfer: ALREADY CLOSED on live by Batch A (20261124142100_rls_close_batch_a_money_tables.sql):
--     row security on, four policies intercompany_transfer_{select,insert,update,delete}_finance_seat on
--     can_use_billing_money_tables(), which excludes placement agents and Team Leads. [V: pg_policy]
--     The old section here (open SELECT using (true) + can_write_billing_data() writes) would have WIDENED that table:
--     any signed-in login could read it again and compliance_manager could write it. Removed, not merely deferred. [V/I]
--
-- WHAT THIS FILE STILL DOES: it changes WHO IS IN TWO GATE FUNCTIONS and nothing else.
--   * public.can_write_billing_data()  loses 'placement_agent'.
--   * public.can_read_billing_data()   stops delegating to it and carries its OWN list, which still includes
--     'placement_agent', so every READ is unchanged (Pipeline.jsx reads billing_profile.billing_setup_complete / status
--     through it).
-- Policies live today (re-read 2026-11-28, after #1240 was applied) that call can_write_billing_data(): accounting_invoice,
-- billing_profile and payer_alias (insert/update/delete each), invoice_line_item (insert/update/delete) and the
-- billing_audit_log insert; and can_read_billing_data(): billing_profile and payer_alias SELECT only.
-- [V: pg_policy; no function body in public references either gate.]
-- So the effective change is: a placement agent can no longer insert, change or delete an invoice header, a billing
-- profile, a payer alias or an invoice line, or insert a billing_audit_log row, and keeps every read. The invoice-line and
-- audit-log policies are #1240's; they call can_write_billing_data(), so they follow this change with no further edit
-- (and with no collision).
--
-- has_finance_access() is still the first arm of can_write_billing_data(), so a placement agent who also holds the
-- accounting department keeps write access by that route, exactly as any other seat does.
--
-- WHAT THIS DOES NOT DO: it creates, changes or drops no policy, so it does not restrict any table by itself.
-- #1240 is applied. accounting_payment, collection_case, collection_effort and intercompany_transfer are gated by
-- can_use_billing_money_tables(), not by these two functions, and a placement agent is already refused writes on them
-- (live 2026-11-28, before and after this change). Reads are unchanged: accounting_invoice, accounting_payment,
-- invoice_line_item and billing_audit_log keep a select policy of true, so a placement agent still reads them. [V]
--
-- ORDER WITH #1240: #1240 (20261128010000) is merged and applied on live, and this file creates and drops no policy, so
-- there is nothing left to collide with (both apply orders were proved on a throwaway cluster:
-- scripts/verify-placement-agent-writes-sql.sh).
-- LEDGER: this file's version, 20261128024500, is later than the live ledger max (20261128010000, read 2026-11-28) and sorts
-- BETWEEN #1235's 20261128023000 and #1242's 20261128131037. Merge order matters (CLAUDE.md section 0A rule 3: db push
-- refuses a pending file older than the newest applied version): #1236 (20261128020000) and #1235 (20261128023000) must be
-- applied BEFORE this one or be re-stamped; #1242 and every later stamp sort after it and are not affected.
-- KNOWN LIMIT: has_finance_access() is still the first arm of can_write_billing_data(). A placement agent who is later
-- given the accounting department, an active finance_access_grant, or platform role admin keeps write access by that
-- route. None exists on live today (read 2026-11-28: both placement agents have only the placement department, role
-- user, no grant).

-- ======================= DECIDED 2026-11-28 (Troy): placement agents do not transfer or discharge residents =======================
-- Found by the live dry run of 2026-11-28 (supabase/tests/placement_agent_writes/05_live_dry_run_states_and_rpcs.sql). [V] = read from
-- live or shown by that run; [I] = inferred.
-- transfer_resident() and discharge_resident() are SECURITY INVOKER with no authorization of their own, and they call the INVOKER
-- generate_transfer_final_invoice() / generate_discharge_final_invoice(). Everything they write runs AS THE CALLER, under row security. [V]
-- With placement_agent out of can_write_billing_data(), as a placement agent (real login, rolled back):
--   * Transfer to another home, MasterCare resident:  the move SUCCEEDS but the old home's final invoice is NOT created. The RLS refusal is
--     caught by transfer_resident's own EXCEPTION block and returned as final_invoice.success=false. Before: invoice created. [V]
--   * Discharge, MasterCare resident:  the whole discharge FAILS with 42501 "new row violates row-level security policy for table
--     accounting_invoice". Before: succeeds, 1 invoice. [V]
--   * Discharge, private-pay (calendar-based) resident:  discharge_resident returns success=true but the resident's billing profile is
--     NOT ended and stays status 'active' (the UPDATE matches zero rows under row security and raises nothing). Before: ended. [V]
--     A discharged resident with a live billing profile can be billed by the recurring run. [I: not run]
-- An executive director gets identical results before and after. [V]
-- DECISION: placement agents do not transfer or discharge residents at this time, so this file keeps the gate change AND the client
-- hides every control that reaches those two RPCs for placement_agent only (canTransferOrDischargeResident in src/lib/permissions.js;
-- ResidentDetail.jsx, ResidentEditDialog.jsx, TransferDialog.jsx; src/lib/__tests__/placementAgentTransferDischarge.test.js).
-- WHAT THAT IS NOT: a database control. Both RPCs stay executable by any signed-in login (and, being INVOKER, by anon, which should then
-- fail on table privileges) [V grants; the failure is I], so a placement agent who calls them straight through the API still gets the partial results above.
-- Closing that is a change to two live billing functions (a gate at the top of each), left to its own reviewed PR: docs/agent/
-- SECURITY_REVIEW_BACKLOG.md item 10. Nothing in this file touches either function.

-- ---------------------------------------------------------------- the reads
-- Today's membership, frozen as its own list. Changing who may write no longer changes who may read.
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
  'Read gate for the billing_profile and payer_alias SELECT policies only; '
  'accounting_invoice and the other billing tables have their own select '
  'policies. Keeps placement_agent, which needs billing_setup_complete on the '
  'pipeline board. Deliberately a separate list from can_write_billing_data().';

revoke all on function public.can_read_billing_data() from public, anon;
grant execute on function public.can_read_billing_data() to authenticated, service_role;

-- --------------------------------------------------------------- the writes
-- Identical to the live body with 'placement_agent' removed. Nothing else changes.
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
