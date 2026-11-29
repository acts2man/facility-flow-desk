-- LIVE dry run for 20261128024500_placement_agent_no_financial_writes.sql. Read-only in effect: ONE transaction-scoped DO block that
--   1. records, for every ACTIVE real login (by primary role only; no names or emails are selected into the output), whether a
--      real write is admitted on seven tables, as that login with its real JWT subject, BEFORE the change;
--   2. executes the migration text inside the block;
--   3. records the same again AFTER;
--   4. ends in an unconditional RAISE EXCEPTION carrying the report, so NOTHING persists: the migration DDL, every probe write and
--      the temp function are all rolled back (the temp function is session-local and dies with the connection).
-- Run it through a read/write SQL connection that is NOT the migration path (this is not an apply, CLAUDE.md section 0A rule 1: the
-- DDL never commits). Afterwards confirm: the gate function hashes are unchanged and the migration ledger has no new row.
--
-- Probe letters per seat, in this order:  inv.I inv.U | prof.I prof.U | payer.I payer.U | icx.U | pay.U line.U case.U
--   W = the write took effect (rolled back)     - = refused (42501) or no visible row to change
--   x = the policy ADMITTED the write and it failed on a later constraint or trigger (nothing was written). Inserts use minimal dummy
--       values, so an admitted insert often ends as x; the update probes are the conclusive ones.
-- inv/prof/payer: the three tables whose write policies call can_write_billing_data() (this PR changes who passes).
-- icx: intercompany_transfer, finance-seat gate (already closed on live; must be identical before and after).
-- pay/line/case: accounting_payment, invoice_line_item, collection_case: still authenticated_all on live; they belong to #1240 and
--   MUST be identical before and after this PR (shown so nobody reads this PR as having closed them).
create or replace function pg_temp.zz_try(p_sql text) returns text language plpgsql as $f$
declare v_n bigint := 0;
begin
  begin
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception 'ZZUNDO';
  exception when others then
    if sqlerrm = 'ZZUNDO' then return case when v_n > 0 then 'W' else '-' end; end if;
    return case when sqlstate = '42501' then '-' else 'x' end;
  end;
end $f$;

do $dry$
declare
  v_ids uuid[]; v_roles text[]; v_b text[] := '{}'; v_a text[] := '{}'; v_gb text[] := '{}'; v_ga text[] := '{}';
  v_res uuid; i int; v_sig text; v_gate boolean; v_out text := ''; r record;
  v_md5_before text; v_md5_after text; v_rd_before text; v_rd_after text;
begin
  select array_agg(up.id order by coalesce(fa.assigned_role,'~'), up.id),
         array_agg(coalesce(fa.assigned_role, '(no functional role)') || case when up.role = 'admin' then '+platform-admin' else '' end order by coalesce(fa.assigned_role,'~'), up.id)
    into v_ids, v_roles
    from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active;
  select resident_id into v_res from public.billing_profile where resident_id is not null limit 1;
  select md5(prosrc) into v_md5_before from pg_proc where oid = 'public.can_write_billing_data()'::regprocedure;
  select md5(prosrc) into v_rd_before  from pg_proc where oid = 'public.can_read_billing_data()'::regprocedure;

  -- BEFORE
  for i in 1 .. coalesce(array_length(v_ids, 1), 0) loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_ids[i], 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_ids[i]::text, true);
    set local role authenticated;
    v_gate := public.can_write_billing_data();
    v_sig := pg_temp.zz_try($q$insert into public.accounting_invoice (llc_id) values ('ZZ-DRYRUN')$q$)
          || pg_temp.zz_try($q$update public.accounting_invoice set llc_id = llc_id where id = (select id from public.accounting_invoice limit 1)$q$) || ' '
          || pg_temp.zz_try(format($q$insert into public.billing_profile (resident_id, payer_name) values (%L, 'ZZ-DRYRUN')$q$, v_res))
          || pg_temp.zz_try($q$update public.billing_profile set payer_name = payer_name where id = (select id from public.billing_profile limit 1)$q$) || ' '
          || pg_temp.zz_try($q$insert into public.payer_alias (alias, canonical) values ('ZZ-DRYRUN', 'zz_dryrun')$q$)
          || pg_temp.zz_try($q$update public.payer_alias set alias = alias where id = (select id from public.payer_alias limit 1)$q$) || ' '
          || pg_temp.zz_try($q$update public.intercompany_transfer set amount = amount where id = (select id from public.intercompany_transfer limit 1)$q$) || ' '
          || pg_temp.zz_try($q$update public.accounting_payment set amount = amount where id = (select id from public.accounting_payment limit 1)$q$)
          || pg_temp.zz_try($q$update public.invoice_line_item set amount = amount where id = (select id from public.invoice_line_item limit 1)$q$)
          || pg_temp.zz_try($q$update public.collection_case set status = status where id = (select id from public.collection_case limit 1)$q$);
    reset role;
    v_b := v_b || v_sig; v_gb := v_gb || v_gate::text;
  end loop;

  -- APPLY the migration text inside this transaction (rolled back below)
  execute $mig$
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
  $mig$;

  select md5(prosrc) into v_md5_after from pg_proc where oid = 'public.can_write_billing_data()'::regprocedure;
  select md5(prosrc) into v_rd_after  from pg_proc where oid = 'public.can_read_billing_data()'::regprocedure;

  -- AFTER
  for i in 1 .. coalesce(array_length(v_ids, 1), 0) loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_ids[i], 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_ids[i]::text, true);
    set local role authenticated;
    v_gate := public.can_write_billing_data();
    v_sig := pg_temp.zz_try($q$insert into public.accounting_invoice (llc_id) values ('ZZ-DRYRUN')$q$)
          || pg_temp.zz_try($q$update public.accounting_invoice set llc_id = llc_id where id = (select id from public.accounting_invoice limit 1)$q$) || ' '
          || pg_temp.zz_try(format($q$insert into public.billing_profile (resident_id, payer_name) values (%L, 'ZZ-DRYRUN')$q$, v_res))
          || pg_temp.zz_try($q$update public.billing_profile set payer_name = payer_name where id = (select id from public.billing_profile limit 1)$q$) || ' '
          || pg_temp.zz_try($q$insert into public.payer_alias (alias, canonical) values ('ZZ-DRYRUN', 'zz_dryrun')$q$)
          || pg_temp.zz_try($q$update public.payer_alias set alias = alias where id = (select id from public.payer_alias limit 1)$q$) || ' '
          || pg_temp.zz_try($q$update public.intercompany_transfer set amount = amount where id = (select id from public.intercompany_transfer limit 1)$q$) || ' '
          || pg_temp.zz_try($q$update public.accounting_payment set amount = amount where id = (select id from public.accounting_payment limit 1)$q$)
          || pg_temp.zz_try($q$update public.invoice_line_item set amount = amount where id = (select id from public.invoice_line_item limit 1)$q$)
          || pg_temp.zz_try($q$update public.collection_case set status = status where id = (select id from public.collection_case limit 1)$q$);
    reset role;
    v_a := v_a || v_sig; v_ga := v_ga || v_gate::text;
  end loop;

  -- one line per (role, before, after): "n x role | gate b>a | probes before -> after"
  for r in
    select v_roles[g] as role, v_gb[g] as gb, v_ga[g] as ga, v_b[g] as b, v_a[g] as a, count(*) n
      from generate_subscripts(v_ids, 1) g group by 1, 2, 3, 4, 5 order by 1, 4
  loop
    v_out := v_out || format(E'%s x %s | gate %s>%s | %s -> %s\n', r.n, r.role, left(r.gb, 1), left(r.ga, 1), r.b, r.a);
  end loop;
  raise exception E'ZZDRYRUN logins=%\nwrite gate md5 % -> % (changed=%)  read gate md5 % -> % (changed=%)\n%',
    coalesce(array_length(v_ids, 1), 0), v_md5_before, v_md5_after, v_md5_before <> v_md5_after, v_rd_before, v_rd_after, v_rd_before <> v_rd_after, v_out;
end
$dry$;
