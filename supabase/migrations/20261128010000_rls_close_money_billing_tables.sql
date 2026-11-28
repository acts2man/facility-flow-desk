-- RLS money / billing lane, batch 2: ten billing tables that still carry one policy that lets ANY signed-in login read AND write.
-- DRAFT. Needs an INDEPENDENT REVIEWER before merge (it changes who can write payment, invoice-line, audit and collections data).
-- Proof (rolled back, live):  supabase/tests/rls_money_billing/02_live_rollback_test.sql   (fingerprint: 00_fingerprint.sql)
-- One-step undo (outside this folder, so a merge can never apply it): supabase/rollbacks/20261128010000_rollback_rls_close_money_billing_tables.sql
-- Tags: [VERIFIED] = read from live or from the code on 2026-11-28, [REPORTED] = stated in the repo's owner-decision docs, [INFERRED] = my reading.
--
-- BEFORE (live, read 2026-11-28) [VERIFIED]
--   Row security is ON for all ten, but each table's only policy is `FOR ALL TO authenticated USING (true) WITH CHECK (true)`
--   (billing_audit_log: billing_audit_log_authenticated_all), so any signed-in login, including a caregiver, a home director or IT,
--   can read, insert, change and delete every row through the API. The exception is collections_worklist_item, which was
--   ALREADY gated for read and update (cwi_read / cwi_write); the task description listed it as open, live says otherwise.
--   anon and PUBLIC hold nothing on any of the ten. Rows: accounting_customer 12, accounting_payment 4,378, billing_audit_log 5,086,
--   billing_entity 13, billing_flag 50, billing_flag_group 6, collection_case 484, collection_effort 1,875,
--   collections_worklist_item 2,901, invoice_line_item 2,630.
--
-- WHAT THIS DOES (reuses the gates that already exist; no new role, no new gate function)
--   can_use_billing_money_tables()  = "the finance seat" gate (Batch A, #1199, #1209): has_finance_access(), the app_manager /
--                                     executive_director / office_manager primary roles, accounting_manager / resident_services_coordinator,
--                                     a Finance or Bank Activity tab grant. Team Leads (compliance_manager) and placement agents are OUT.
--   can_write_billing_data()        = the gate accounting_invoice / billing_profile / payer_alias WRITES already use (20261123033000);
--                                     it also admits compliance_manager and placement_agent (open PR #1097 removes placement_agent from it).
--
--   table                       READ                         WRITE
--   --------------------------  ---------------------------  -----------------------------------------------------------------
--   collection_case             finance seat                 finance seat (insert, update, delete)
--   collection_effort           finance seat                 finance seat (insert only; update/delete are blocked by trigger and by no grant)
--   collections_worklist_item   unchanged (cwi_read)         unchanged gate (cwi_write); its WITH CHECK (true) becomes the same gate
--   accounting_payment          UNCHANGED: any signed-in     finance seat (insert, update, delete)
--   accounting_customer         UNCHANGED: any signed-in     finance seat
--   billing_entity              UNCHANGED: any signed-in     finance seat
--   billing_flag                UNCHANGED: any signed-in     finance seat
--   billing_flag_group          UNCHANGED: any signed-in     finance seat
--   invoice_line_item           UNCHANGED: any signed-in     can_write_billing_data() (same gate as the invoice header)
--   billing_audit_log           UNCHANGED: any signed-in     INSERT can_write_billing_data(); DELETE finance seat; UPDATE nobody
--
-- WHY READS ARE LEFT OPEN ON SEVEN TABLES (the honest part)
--   [VERIFIED by reading the code] placement agents and Team Leads open the resident Billing tab: ResidentDetail.jsx has no role gate for it
--   (only caregiver, care_home_staff, care_home_admin and home_admin get the limited view). That tab reads accounting_payment (payment
--   history, cash on account, statements, activity), accounting_customer (new-invoice dialogs), billing_entity (statements and the invoice
--   PDF), invoice_line_item (invoice edit and PDF), billing_audit_log (Audit tab) and the billing_flag catalog (chips on every resident
--   page). Closing those READS would not error: the adapter returns [] for a blocked read, so a resident would silently look unpaid, with
--   no flag colours and "No audit records yet". That needs a screen change and an owner decision first, exactly as
--   docs/agent/RLS_OPS_LANE_PLANS.md already says for accounting_payment, so this migration closes WRITES there and leaves READS.
--   The collections tables are different: Batch A already blanked the Collections sub-tab for promise_to_pay for these seats
--   [REPORTED, owner decision 2026-11-25], and nobody outside the finance gate wrote them in the logs (below).
--
-- EVIDENCE THAT NO LEGITIMATE NON-FINANCE WRITER IS BEING CUT OFF
--   * API gateway logs, 2026-11-21 to 2026-11-28 [VERIFIED, with a positive control: the same query returns the real logins' reads of
--     accounting_invoice / user_profile / resident]. Every user write to these ten tables came from the accounting manager (115f6bc1) or
--     the executive director (7c46209b). The only other writers were edge functions using the service secret key (stripe-webhook ->
--     accounting_payment / billing_audit_log), which bypasses row security. No Team Lead or placement agent wrote any of them.
--     CAVEAT: 2026-11-21/22 had no traffic and 2026-11-26 was Thanksgiving, so real coverage is about four working days. Not a proof of absence.
--   * Every SECURITY DEFINER function, trigger function, cron job and edge function that writes these tables runs as postgres or
--     service_role, both BYPASSRLS [VERIFIED live pg_proc / cron.job / code]. Nothing changes for them.
--   * SECURITY INVOKER functions run as the CALLER. activate_resident, discharge_resident and transfer_resident (all INVOKER) call the
--     INVOKER generate_* functions, which insert invoice_line_item as the caller [VERIFIED live pg_proc]. That is why invoice_line_item and
--     the billing_audit_log INSERT use can_write_billing_data(): the SAME set of seats that can already insert the invoice header
--     (accounting_invoice_insert_billing_writer), so those flows keep working for exactly the seats they work for today.
--   * ensure_collection_case and log_collection_effort are INVOKER too; their only client caller outside the finance pages is the resident
--     Billing > Collections sub-tab (see KNOWN SIDE EFFECTS).
--
-- WHAT STOPS WORKING FOR WHOM (each is an owner-decision item)
--   * Team Leads and placement agents can no longer record, edit, void or delete a PAYMENT, or create an invoice-flag catalog entry
--     ("Other (type a name)" in the Add flag picker). The dialogs are still visible (no role check inside them); a refused write raises
--     an error, it does not fail silently. Both owner decisions already say these seats do not change money [REPORTED: Gap 1 in
--     RLS_OPS_LANE_PLANS.md; #1097 title]. Nobody in either seat wrote a payment in the logs above [VERIFIED, thin window].
--   * Team Leads and placement agents see an EMPTY resident Billing > Collections sub-tab (no cases, no efforts). Silent, like the
--     promise_to_pay / PNI sub-tabs since Batch A. /finance-reports collections reports, /daily-operations "stale collection cases" and
--     /finance-alerts come up empty for a Team Lead.
--   * CreditMemoDialog.jsx:293-295 is the WRITE-OFF branch (lines 258-305), not the standard credit memo (lines 306-354), which never touches
--     collections [VERIFIED, read the file]. The write-off writes the memo row and updates the SOURCE invoice first (lines 260-290), then looks up
--     the invoice's collection cases with CollectionCase.filter({resident_id, invoice_id}) (line 293), closes them (295) and only then writes the
--     audit row (298). collection_case has NO invoice_id column [VERIFIED live, 2026-11-28], and the entity adapter throws on a PostgREST error
--     (supabaseEntities.js filter(): `if (error) throw error`) [VERIFIED, read the code], so that lookup most likely fails for EVERY seat today,
--     before this migration, after both invoice updates are written and before the audit row [INFERRED: no write-off appears in the 4 days of
--     gateway logs, so it has not been seen failing]. An earlier draft of this header said a Team Lead's case update would "throw" after this
--     migration: that was wrong. Dry run 2026-11-28 [VERIFIED, all 8 real logins, triggers on, rolled back]: the lookup fails with 42703
--     `column "invoice_id" does not exist` for EVERY seat both BEFORE and AFTER this migration, after the memo row and the source invoice
--     (write_offs_applied +1, balance -1) are written; the standard credit memo has no failing step for any seat before or after. What this
--     migration changes: if the lookup were fixed to the resident's open cases, a Team Lead or placement agent would see 0 and close 0
--     (before: 1 and 1), so the case would stay open with a stale balance, silently.
--     Not changed here: fixing the lookup (filter by the resident's open cases, or add the column) is a client / schema decision for the owner.
--   * Resident Billing > Collections > Log activity for a Team Lead or placement agent: the sub-tab is empty (0 cases visible), log_collection_effort
--     returns ok=false 'collection_case not found' (no error), and ensure_collection_case() no longer finds the existing case, so it reaches its
--     INSERT and fails [VERIFIED by the dry run: refused 42P10 for all four such logins]. 42P10 is NOT a permission error: the function's
--     ON CONFLICT (resident_id, coalesce(llc_id,'')) matches no unique index (the only partial unique index, uq_open_case_per_resident_payer, also
--     includes payer_alias_id) [VERIFIED live], so that INSERT path fails for EVERY seat whenever no open case exists. Pre-existing; not changed here.
--   * Anyone who deletes billing_audit_log rows: only the Purge Test Resident tool does, and only seats in the finance gate can now.
--
-- WHAT IS DELIBERATELY NOT CHANGED
--   * Reads of the seven tables above; every function body; every trigger; every view; every cron job; the two gate functions.
--   * collections_worklist_item's gate (has_finance_access() OR exec / app_manager / accounting_manager) differs from the finance-seat gate
--     (it excludes a resident_services_coordinator-only login and a Finance-tab-only login). No real login is affected [VERIFIED by the dry
--     run]; aligning them would WIDEN access, which is the owner's decision. _has_functional_role() does not check is_active, so a
--     deactivated login that still holds a valid token passes cwi_read / cwi_write until the token expires (the leaver-lock bans the login);
--     noted, not changed.
--   * resident_billing_flag, invoice_pending_payment, accounting_invoice reads (owner decisions in RLS_OPS_LANE_PLANS.md).
--   * Out-of-scope finding: the edge function render-payment-receipt reads any payment with the SERVICE key and has no caller check
--     [INFERRED from the code trace]; row security cannot help there.
--
-- ORDERING. Version must be later than max(version) in the live ledger at merge time (20261127182000 when drafted, 2026-11-28) and later
-- than every open pull request's migration. Re-check immediately before merging (CLAUDE.md section 0A rule 3).

-- 0. The gates this file reuses must exist and run as their owner. They are NOT redefined here. -----------------------------------------
--    The two gates the NEW policies call must also be closed to anon. has_finance_access() and _has_functional_role() (used only by the
--    unchanged cwi_* policy) are still anon-executable on live [VERIFIED 2026-11-28]; open PR #1235 takes that off, so it is not asserted here.
do $pre$
declare f text;
begin
  foreach f in array array['public.can_use_billing_money_tables()', 'public.can_write_billing_data()', 'public.has_finance_access()',
                           'public._has_functional_role(text[])'] loop
    if not exists (select 1 from pg_proc where oid = f::regprocedure and prosecdef) then
      raise exception 'pre-check: % is missing or is not SECURITY DEFINER', f;
    end if;
  end loop;
  foreach f in array array['public.can_use_billing_money_tables()', 'public.can_write_billing_data()'] loop
    if has_function_privilege('anon', f::regprocedure, 'execute') then
      raise exception 'pre-check: anon can execute %', f;
    end if;
  end loop;
end $pre$;

-- 1. Collections: read AND write on the finance-seat gate --------------------------------------------------------------------------
drop policy if exists authenticated_all on public.collection_case;
create policy collection_case_select_finance_seat on public.collection_case for select to authenticated
  using ((select public.can_use_billing_money_tables()));
create policy collection_case_insert_finance_seat on public.collection_case for insert to authenticated
  with check ((select public.can_use_billing_money_tables()));
create policy collection_case_update_finance_seat on public.collection_case for update to authenticated
  using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy collection_case_delete_finance_seat on public.collection_case for delete to authenticated
  using ((select public.can_use_billing_money_tables()));

-- collection_effort is append-only (triggers refuse update and delete, and `authenticated` holds only INSERT + SELECT): two policies.
drop policy if exists authenticated_all on public.collection_effort;
create policy collection_effort_select_finance_seat on public.collection_effort for select to authenticated
  using ((select public.can_use_billing_money_tables()));
create policy collection_effort_insert_finance_seat on public.collection_effort for insert to authenticated
  with check ((select public.can_use_billing_money_tables()));

-- collections_worklist_item: keep cwi_read exactly as it is; replace only cwi_write's WITH CHECK (true) with the same gate as its USING.
drop policy if exists cwi_write on public.collections_worklist_item;
create policy cwi_write on public.collections_worklist_item for update to authenticated
  using (public.has_finance_access() or public._has_functional_role(array['executive_director'::text, 'app_manager'::text, 'accounting_manager'::text]))
  with check (public.has_finance_access() or public._has_functional_role(array['executive_director'::text, 'app_manager'::text, 'accounting_manager'::text]));
revoke references, trigger on public.collections_worklist_item from authenticated;

-- 2. Reads stay open, writes go to the finance-seat gate ---------------------------------------------------------------------------
do $reads_open_writes_finance$
declare t text;
begin
  foreach t in array array['accounting_payment', 'accounting_customer', 'billing_entity', 'billing_flag', 'billing_flag_group'] loop
    execute format('drop policy if exists authenticated_all on public.%I', t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_select_authenticated', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.can_use_billing_money_tables()))', t || '_insert_finance_seat', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()))', t || '_update_finance_seat', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select public.can_use_billing_money_tables()))', t || '_delete_finance_seat', t);
  end loop;
end $reads_open_writes_finance$;

-- 3. invoice_line_item: reads open, writes = the invoice header's own write gate -------------------------------------------------------
drop policy if exists authenticated_all on public.invoice_line_item;
create policy invoice_line_item_select_authenticated on public.invoice_line_item for select to authenticated using (true);
create policy invoice_line_item_insert_billing_writer on public.invoice_line_item for insert to authenticated
  with check ((select public.can_write_billing_data()));
create policy invoice_line_item_update_billing_writer on public.invoice_line_item for update to authenticated
  using ((select public.can_write_billing_data())) with check ((select public.can_write_billing_data()));
create policy invoice_line_item_delete_billing_writer on public.invoice_line_item for delete to authenticated
  using ((select public.can_write_billing_data()));

-- 4. billing_audit_log: append for the seats that can write money, delete for the finance seat, update for nobody -------------------------
drop policy if exists billing_audit_log_authenticated_all on public.billing_audit_log;
create policy billing_audit_log_select_authenticated on public.billing_audit_log for select to authenticated using (true);
create policy billing_audit_log_insert_billing_writer on public.billing_audit_log for insert to authenticated
  with check ((select public.can_write_billing_data()));
create policy billing_audit_log_delete_finance_seat on public.billing_audit_log for delete to authenticated
  using ((select public.can_use_billing_money_tables()));
-- No client code ever updates this table [VERIFIED]; with no UPDATE policy a refused update is silent, so take the privilege as well.
revoke update on public.billing_audit_log from authenticated;

-- 5. anon / PUBLIC hold nothing on these tables today; say so in the migration so it stays that way -----------------------------------------
revoke all on public.accounting_customer, public.accounting_payment, public.billing_audit_log, public.billing_entity, public.billing_flag,
              public.billing_flag_group, public.collection_case, public.collection_effort, public.collections_worklist_item,
              public.invoice_line_item
  from public, anon;

-- 6. Self-check: any surprise aborts the whole migration -------------------------------------------------------------------------------
do $check$
declare
  r record; v_n int; v_expected int;
begin
  -- (table, policy, command, predicate fragment that must appear; '' = literal true for a SELECT)
  create temp table zz_expect(tbl text, pol text, cmd "char", frag text) on commit drop;
  insert into zz_expect values
    ('collection_case', 'collection_case_select_finance_seat', 'r', 'can_use_billing_money_tables'),
    ('collection_case', 'collection_case_insert_finance_seat', 'a', 'can_use_billing_money_tables'),
    ('collection_case', 'collection_case_update_finance_seat', 'w', 'can_use_billing_money_tables'),
    ('collection_case', 'collection_case_delete_finance_seat', 'd', 'can_use_billing_money_tables'),
    ('collection_effort', 'collection_effort_select_finance_seat', 'r', 'can_use_billing_money_tables'),
    ('collection_effort', 'collection_effort_insert_finance_seat', 'a', 'can_use_billing_money_tables'),
    ('collections_worklist_item', 'cwi_read', 'r', 'has_finance_access'),
    ('collections_worklist_item', 'cwi_write', 'w', 'has_finance_access'),
    ('invoice_line_item', 'invoice_line_item_select_authenticated', 'r', ''),
    ('invoice_line_item', 'invoice_line_item_insert_billing_writer', 'a', 'can_write_billing_data'),
    ('invoice_line_item', 'invoice_line_item_update_billing_writer', 'w', 'can_write_billing_data'),
    ('invoice_line_item', 'invoice_line_item_delete_billing_writer', 'd', 'can_write_billing_data'),
    ('billing_audit_log', 'billing_audit_log_select_authenticated', 'r', ''),
    ('billing_audit_log', 'billing_audit_log_insert_billing_writer', 'a', 'can_write_billing_data'),
    ('billing_audit_log', 'billing_audit_log_delete_finance_seat', 'd', 'can_use_billing_money_tables');
  for r in select unnest(array['accounting_payment', 'accounting_customer', 'billing_entity', 'billing_flag', 'billing_flag_group']) t loop
    insert into zz_expect values
      (r.t, r.t || '_select_authenticated', 'r', ''),
      (r.t, r.t || '_insert_finance_seat', 'a', 'can_use_billing_money_tables'),
      (r.t, r.t || '_update_finance_seat', 'w', 'can_use_billing_money_tables'),
      (r.t, r.t || '_delete_finance_seat', 'd', 'can_use_billing_money_tables');
  end loop;

  -- 6a. every expected policy exists, with the right command and the right predicate
  for r in select * from zz_expect loop
    select count(*) into v_n from pg_policy p
     where p.polrelid = ('public.' || r.tbl)::regclass and p.polname = r.pol and p.polcmd = r.cmd
       and (case when r.frag = '' then pg_get_expr(p.polqual, p.polrelid) = 'true'
                 else coalesce(pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) ilike '%' || r.frag || '%' end)
       and p.polroles = array[(select oid from pg_roles where rolname = 'authenticated')]::oid[];
    if v_n <> 1 then raise exception 'self-check: policy % on % is missing or wrong', r.pol, r.tbl; end if;
  end loop;

  -- 6b. nothing else is left: each table has exactly the expected policies, and no write policy is a bare `true`
  for r in select distinct tbl from zz_expect loop
    select count(*) into v_expected from zz_expect where tbl = r.tbl;
    select count(*) into v_n from pg_policy where polrelid = ('public.' || r.tbl)::regclass;
    if v_n <> v_expected then raise exception 'self-check: % has % policies, expected %', r.tbl, v_n, v_expected; end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || r.tbl)::regclass) then
      raise exception 'self-check: row security is off on %', r.tbl;
    end if;
    if exists (select 1 from pg_policy p where p.polrelid = ('public.' || r.tbl)::regclass and p.polcmd <> 'r'
                  and (pg_get_expr(p.polqual, p.polrelid) = 'true' or pg_get_expr(p.polwithcheck, p.polrelid) = 'true')) then
      raise exception 'self-check: % still has a write policy that is literally true', r.tbl;
    end if;
    if has_table_privilege('anon', 'public.' || r.tbl, 'select,insert,update,delete,truncate,references,trigger')
       or has_table_privilege('authenticated', 'public.' || r.tbl, 'truncate')
       or has_table_privilege('authenticated', 'public.' || r.tbl, 'references')
       or has_table_privilege('authenticated', 'public.' || r.tbl, 'trigger') then
      raise exception 'self-check: unexpected privilege on %', r.tbl;
    end if;
  end loop;

  -- 6c. privileges that were deliberately narrowed or kept
  if has_table_privilege('authenticated', 'public.billing_audit_log', 'update') then
    raise exception 'self-check: authenticated can still update billing_audit_log';
  end if;
  if not has_table_privilege('authenticated', 'public.billing_audit_log', 'insert,select,delete') then
    raise exception 'self-check: billing_audit_log lost an intended privilege';
  end if;
  if has_table_privilege('authenticated', 'public.collection_effort', 'update,delete') then
    raise exception 'self-check: collection_effort became updatable';
  end if;
  -- 6d. the roles that bypass row security still do (every definer function, cron job and edge function depends on it)
  if exists (select 1 from pg_roles where rolname in ('postgres', 'service_role') and not rolbypassrls) then
    raise exception 'self-check: postgres or service_role no longer bypasses row security';
  end if;
end $check$;
