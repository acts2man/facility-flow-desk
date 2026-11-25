-- DRAFT - NOT APPLIED, NOT RUN. Batch A of the 26 "row security off" tables (money tables). Reviewed by the owner before it
-- merges. Proof script (rolled back, to be run only on the owner's "ready"): supabase/tests/rls_batch_a/01_rollback_test.sql
-- (the one-step undo: supabase/rollbacks/20261124142100_rollback_rls_close_batch_a_money_tables.sql, NOT in this folder, so a
-- merge can never apply it).
--
-- Eleven tables have row security OFF and no policy, and give every signed-in login SELECT / INSERT / UPDATE / DELETE plus
-- TRUNCATE, REFERENCES and TRIGGER (TRUNCATE is not subject to RLS at all). `anon` holds nothing on any of them.
-- Read from live 2026-11-24 (estimates): bed_lease_payout_obligation 198, bed_lease_payout_payment 128,
-- bed_lease_payout_rate 39, intercompany_transfer 91, mastercare_remittance 272, mastercare_report_dispatch 19,
-- pni_statement 134, pni_transaction 561, promise_to_pay 380, billing_exception and card_holder (no estimate yet).
-- `receipt_pending` is NOT in this batch (owner decision: it is read and updated by token from /submit-receipt/:token).
--
-- WHAT THIS DOES
--   1. Enables row level security on the eleven (not FORCE: the table owner `postgres`, `service_role` and the AI read-only
--      role `ai_readonly_reader` all carry BYPASSRLS on live, so every SECURITY DEFINER function, trigger, cron job and
--      edge function keeps working, and so does the AI triage layer that reads intercompany_transfer, pni_statement and
--      promise_to_pay).
--   2. Adds per-table, per-command policies. Each gate is a SECURITY DEFINER predicate that reads auth.uid() and never a
--      client-supplied role, in the shape of public.can_access_pipeline() (migration 20261007004324).
--   3. Revokes TRUNCATE / REFERENCES / TRIGGER from `authenticated`, and everything from `anon` / PUBLIC.
--   4. Corrects the comment on can_use_cardholder_contacts() (owner decision 2026-11-24, see below).
--   5. Keeps two integrity paths working that RLS would otherwise have weakened (see KEEPS WORKING).
--
-- WHO MAY DO WHAT
--   billing_exception, intercompany_transfer, mastercare_remittance, mastercare_report_dispatch
--       read + write   can_use_billing_money_tables()
--   pni_statement, pni_transaction, promise_to_pay
--       read           can_read_resident_billing_tables()  = can_use_billing_money_tables() OR placement_agent
--       write          can_use_billing_money_tables()      (placement agents are READ ONLY: owner decision 2026-11-24)
--   bed_lease_payout_obligation, bed_lease_payout_payment, bed_lease_payout_rate
--       read + write   can_use_bed_lease_payouts()  = can_use_billing_money_tables() OR the Facilities / Facilities:bed-lease
--                       tab grant (the seats that can open /bed-lease). Owner decision 2026-11-24 overturns the 2026-09-16
--                       "no gate at any layer" decision for these three TABLES: the screens, the function grants and the
--                       access list stay exactly as they were; only the three payout tables stop being world-readable.
--   card_holder
--       read           can_use_cardholder_contacts(false)   (the same gate the merged cardholder_contact table uses)
--       write          can_use_cardholder_contacts(true)
--
--   can_use_billing_money_tables() is true for an ACTIVE login that
--       * passes has_finance_access() (the accounting department, a current finance_access_grant, or a platform admin), OR
--       * has the primary functional role app_manager / executive_director / office_manager / compliance_manager
--         (the four full-access seats; null nav in permissions.js), OR
--       * holds accounting_manager or resident_services_coordinator as the primary OR an additional role
--         (owner decision 2026-11-24: both keep read and write), OR
--       * holds a Finance or Bank Activity tab grant (the app opens the finance and bank pages from those), OR
--       * is a platform admin with no functional role.
--   It is false for caregiver, home_director, home_admin, it_department, placement_agent (on its own), a deactivated login
--   and a signed-in login with no profile.
--
-- KEEPS WORKING (found while doing this)
--   * tg_transport_ride_payout_guard() is a SECURITY INVOKER trigger on resident_transportation. One of its checks asks
--     "does the PNI charge this ride points at still exist?" by reading pni_transaction AS THE CALLER. Once pni_transaction
--     has row security, a seat that may edit a ride but may not read pni_transaction (a Home Director with the Residents tab)
--     would see "no such charge" and the guard would let them CLEAR the charge link - the exact edit the guard exists to
--     refuse (clearing it makes the sync create a second charge). Fix: ALTER FUNCTION ... SECURITY DEFINER. No line of the
--     body changes; it already pins search_path = public; it uses no auth.uid(). The effect is that the existence check
--     sees every row again, as it does today.
--   * Two views ran with their OWNER's rights, so closing the tables would have left the same data readable through them:
--     bed_lease_monthly_owed (read only by the two Bed Lease pages and the invoker function get_reserve_targets) and
--     v_invoice_remittance_state (read only by the SECURITY DEFINER function get_mastercare_outstanding; no client code).
--     Both are switched to security_invoker, so the caller's own row security applies. get_mastercare_outstanding is a
--     definer function, so it is unaffected.
--
-- WHAT IS DELIBERATELY NOT CHANGED
--   * Column visibility. RLS is row-level.
--   * No table grant other than TRUNCATE / REFERENCES / TRIGGER is revoked, so a refused write stays a silent 0-row result
--     or an RLS violation exactly as on every other RLS table in this schema.
--   * can_write_billing_data() / can_read_billing_data() (the billing_profile / invoice gates). Open PR #1097 changes who
--     those admit; nothing here depends on it or collides with it.
--   * The ai_readonly_reader grants, receipt_pending, every function body, every cron job, every other table.
--
-- KNOWN SIDE EFFECTS (each is in the owner-decision list)
--   * A placement agent opening a resident's Billing tab sees the PNI and Collections sub-tabs still read normally and
--     can no longer change anything on them. Their billing-profile and invoice access is governed by #1097, not this file.
--   * A Home Director, caregiver or IT login sees EMPTY PNI / Collections sub-tabs and an empty dashboard follow-up widget
--     (RLS returns zero rows; it does not raise an error).
--   * The amber "Bed-lease payouts still active" badge on a discharged resident and the stop-payouts prompt in the resident
--     edit dialog read bed_lease_payout_rate; a seat outside the bed-lease gate no longer sees them. The database trigger
--     that actually stops payouts on discharge is a definer function and is unaffected.
--
-- ORDERING. This file must carry a version later than max(version) in the live ledger at merge time (20261124033500 when it
-- was drafted, 2026-11-24) and later than every open pull request's migration (highest seen: 20261124134600, #1122).
-- Re-check the ledger and the open branches immediately before merging (CLAUDE.md section 0A rule 3).

-- 1. Gates ---------------------------------------------------------------------------------------------------------

create or replace function public.can_use_billing_money_tables()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.has_finance_access()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- the four full-access seats (canAccess short-circuit; primary role only)
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
             -- owner decision 2026-11-24: accounting_manager and resident_services_coordinator keep read + write,
             -- as the primary OR an additional role
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
             -- tab grants that open the finance and bank pages
          or exists (select 1
                       from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Finance' or tok like 'Bank Activity%')
             -- platform admin with no functional role (canAccess fallback)
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;

-- Read-only widening for the three tables a resident's Billing tab reads (PNI and Collections sub-tabs). A placement agent
-- (primary or additional role) may READ them; every write still needs can_use_billing_money_tables().
create or replace function public.can_read_resident_billing_tables()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.can_use_billing_money_tables()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (normalize_role(fa.assigned_role) = 'placement_agent'
            or coalesce(fa.additional_roles, '[]'::jsonb) ? 'placement_agent')
  );
$fn$;

-- Bed lease payouts (money OUT to partner homes): the finance seats plus whoever holds the tab grant that opens /bed-lease.
create or replace function public.can_use_bed_lease_payouts()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.can_use_billing_money_tables()
      or exists (
    select 1
      from user_profile up
     where up.id = auth.uid()
       and up.is_active
       and coalesce(up.tab_access, '[]'::jsonb) ?| array['Facilities','Facilities:bed-lease']
  );
$fn$;

-- A SECURITY DEFINER function runs as its owner and bypasses RLS; PostgreSQL grants EXECUTE to PUBLIC (and so to anon)
-- by default. Close that for every gate (scripts/lint-definer-grants.mjs enforces it).
revoke all on function public.can_use_billing_money_tables()      from public, anon;
revoke all on function public.can_read_resident_billing_tables()  from public, anon;
revoke all on function public.can_use_bed_lease_payouts()         from public, anon;
grant execute on function public.can_use_billing_money_tables()     to authenticated, service_role;
grant execute on function public.can_read_resident_billing_tables() to authenticated, service_role;
grant execute on function public.can_use_bed_lease_payouts()        to authenticated, service_role;

comment on function public.can_use_billing_money_tables() is
  'Who may read / write the Batch A money tables (billing_exception, intercompany_transfer, mastercare_remittance, mastercare_report_dispatch, and the write side of pni_statement / pni_transaction / promise_to_pay): has_finance_access() (accounting department, a current finance_access_grant, platform admin), the four full-access roles (primary), accounting_manager / resident_services_coordinator (primary or additional), a Finance or Bank Activity tab grant, or a platform admin with no functional role. Active login only. Reads auth.uid(); takes no role argument.';
comment on function public.can_read_resident_billing_tables() is
  'READ gate for pni_statement, pni_transaction and promise_to_pay: can_use_billing_money_tables() OR a placement_agent (primary or additional role). Placement agents are read only; writes use can_use_billing_money_tables().';
comment on function public.can_use_bed_lease_payouts() is
  'Who may read / write bed_lease_payout_obligation, _payment and _rate: can_use_billing_money_tables() OR a Facilities / Facilities:bed-lease tab grant (the seats that can open /bed-lease). Active login only.';

-- Owner decision 2026-11-24: correct the description of the cardholder gate (the merged migration 20261124033500 carries the
-- old text and is not edited). has_finance_access() is the FIRST arm, so anyone in the accounting department, holding a
-- current finance_access_grant, or a platform admin WRITES as well as reads; the resident services coordinator reads through
-- its own arm and also WRITES when it sits in the accounting department - it doubles as an accounting backup.
comment on function public.can_use_cardholder_contacts(boolean) is
  'Who may read (false) / write (true) cardholder_contact and card_holder. has_finance_access() is checked FIRST, so anyone in the accounting department, a current finance_access_grant, or a platform admin WRITES (owner decision 2026-11-24; the resident services coordinator doubles as an accounting backup). Otherwise: the four full-access roles and accounting_manager, a Finance / Setup / Setup:cardholders tab grant, or a platform admin with no functional role may write; a resident_services_coordinator without accounting-department membership, or a Bank Activity tab grant, may read only.';

-- 2. Keep the two integrity paths working ---------------------------------------------------------------------------

-- The body is untouched. It reads pni_transaction to ask whether the charge a ride points at still exists; that must see every
-- row regardless of who edits the ride. It already sets search_path and uses no auth.uid(). (Trigger function: the
-- anon/PUBLIC lint skips `returns trigger`, and PostgreSQL refuses to call it outside a trigger.)
alter function public.tg_transport_ride_payout_guard() security definer;

-- pni_transaction_void_or_delete() is SECURITY INVOKER and returned ok:true without checking that its UPDATE changed a row.
-- Under RLS a placement agent (read only) would see 'voided' while nothing changed. Same body as live, plus one check after each
-- UPDATE: no row changed = refuse in plain words. Still SECURITY INVOKER (not widened). Found by the independent review.

create or replace function public.pni_transaction_void_or_delete(p_txn_id uuid, p_action text, p_reason text default null::text, p_actor_email text default null::text)
 returns jsonb
 language plpgsql
as $function$
DECLARE
  v_txn pni_transaction%rowtype;
  v_touched_money boolean;
  v_on_sent_stmt  boolean;
  v_draft_stmts   uuid[];
BEGIN
  SELECT * INTO v_txn FROM pni_transaction WHERE id = p_txn_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pni_transaction not found');
  END IF;

  -- idempotent: already resolved
  IF v_txn.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', 'voided', 'txn_id', p_txn_id);
  END IF;
  IF v_txn.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', 'deleted', 'txn_id', p_txn_id);
  END IF;

  v_touched_money := (v_txn.check_group_id IS NOT NULL OR v_txn.bank_transaction_id IS NOT NULL);

  v_on_sent_stmt := EXISTS (
    SELECT 1 FROM pni_statement s
    WHERE s.sent_at IS NOT NULL
      AND p_txn_id::text = ANY (s.transaction_ids::text[])
  );

  SELECT COALESCE(array_agg(s.id), '{}') INTO v_draft_stmts
  FROM pni_statement s
  WHERE s.sent_at IS NULL
    AND p_txn_id::text = ANY (s.transaction_ids::text[]);

  IF p_action = 'delete' THEN
    IF v_touched_money OR v_on_sent_stmt THEN
      RETURN jsonb_build_object('ok', false, 'must_void', true,
        'error', 'This entry is reconciled or on a sent statement; it must be voided, not deleted.',
        'touched_money', v_touched_money, 'on_sent_statement', v_on_sent_stmt);
    END IF;
    UPDATE pni_transaction
      SET deleted_at = now(), deleted_by = p_actor_email, updated_at = now()
      WHERE id = p_txn_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this entry.');
    END IF;
    RETURN jsonb_build_object('ok', true, 'action', 'deleted', 'txn_id', p_txn_id,
      'affected_draft_statements', v_draft_stmts);

  ELSIF p_action = 'void' THEN
    UPDATE pni_transaction
      SET voided_at = now(), voided_by = p_actor_email, void_reason = p_reason, updated_at = now()
      WHERE id = p_txn_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'You do not have permission to change this entry.');
    END IF;
    RETURN jsonb_build_object('ok', true, 'action', 'voided', 'txn_id', p_txn_id,
      'on_sent_statement', v_on_sent_stmt,
      'affected_draft_statements', v_draft_stmts);

  ELSE
    RETURN jsonb_build_object('ok', false,
      'error', 'invalid action: ' || COALESCE(p_action,'null') || ' (expected void or delete)');
  END IF;
END;
$function$;

revoke all on function public.pni_transaction_void_or_delete(uuid, text, text, text) from public, anon;
grant execute on function public.pni_transaction_void_or_delete(uuid, text, text, text) to authenticated, service_role;

alter view public.bed_lease_monthly_owed      set (security_invoker = on);
alter view public.v_invoice_remittance_state  set (security_invoker = on);

-- 3. Row level security + policies ----------------------------------------------------------------------------------

alter table public.bed_lease_payout_obligation enable row level security;
alter table public.bed_lease_payout_payment    enable row level security;
alter table public.bed_lease_payout_rate       enable row level security;
alter table public.billing_exception           enable row level security;
alter table public.card_holder                 enable row level security;
alter table public.intercompany_transfer       enable row level security;
alter table public.mastercare_remittance       enable row level security;
alter table public.mastercare_report_dispatch  enable row level security;
alter table public.pni_statement               enable row level security;
alter table public.pni_transaction             enable row level security;
alter table public.promise_to_pay              enable row level security;

-- Same gate for every command: the finance tables, and bed lease with its own gate ------------------------------------
do $same_gate$
declare r record;
begin
  for r in select * from (values
      ('billing_exception',           'can_use_billing_money_tables', 'finance_seat'),
      ('intercompany_transfer',       'can_use_billing_money_tables', 'finance_seat'),
      ('mastercare_remittance',       'can_use_billing_money_tables', 'finance_seat'),
      ('mastercare_report_dispatch',  'can_use_billing_money_tables', 'finance_seat'),
      ('bed_lease_payout_obligation', 'can_use_bed_lease_payouts',    'bed_lease_seat'),
      ('bed_lease_payout_payment',    'can_use_bed_lease_payouts',    'bed_lease_seat'),
      ('bed_lease_payout_rate',       'can_use_bed_lease_payouts',    'bed_lease_seat')
    ) v(tbl, gate, suffix)
  loop
    execute format('drop policy if exists %I on public.%I', r.tbl || '_select_' || r.suffix, r.tbl);
    execute format('drop policy if exists %I on public.%I', r.tbl || '_insert_' || r.suffix, r.tbl);
    execute format('drop policy if exists %I on public.%I', r.tbl || '_update_' || r.suffix, r.tbl);
    execute format('drop policy if exists %I on public.%I', r.tbl || '_delete_' || r.suffix, r.tbl);
    execute format('create policy %I on public.%I for select to authenticated using (public.%I())',
                   r.tbl || '_select_' || r.suffix, r.tbl, r.gate);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.%I())',
                   r.tbl || '_insert_' || r.suffix, r.tbl, r.gate);
    execute format('create policy %I on public.%I for update to authenticated using (public.%I()) with check (public.%I())',
                   r.tbl || '_update_' || r.suffix, r.tbl, r.gate, r.gate);
    execute format('create policy %I on public.%I for delete to authenticated using (public.%I())',
                   r.tbl || '_delete_' || r.suffix, r.tbl, r.gate);
  end loop;
end $same_gate$;

-- The three tables a resident's Billing tab reads: placement agents READ, finance seats read + write ------------------
do $resident_billing$
declare t text;
begin
  foreach t in array array['pni_statement','pni_transaction','promise_to_pay'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select_billing_reader', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_finance_seat', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_finance_seat', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_finance_seat', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.can_read_resident_billing_tables())',
                   t || '_select_billing_reader', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_use_billing_money_tables())',
                   t || '_insert_finance_seat', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_use_billing_money_tables()) with check (public.can_use_billing_money_tables())',
                   t || '_update_finance_seat', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_use_billing_money_tables())',
                   t || '_delete_finance_seat', t);
  end loop;
end $resident_billing$;

-- card_holder: the same gate and the same read / write split as cardholder_contact -----------------------------------
drop policy if exists card_holder_select_card_seat on public.card_holder;
drop policy if exists card_holder_insert_card_seat on public.card_holder;
drop policy if exists card_holder_update_card_seat on public.card_holder;
drop policy if exists card_holder_delete_card_seat on public.card_holder;
create policy card_holder_select_card_seat on public.card_holder
  for select to authenticated using (public.can_use_cardholder_contacts(false));
create policy card_holder_insert_card_seat on public.card_holder
  for insert to authenticated with check (public.can_use_cardholder_contacts(true));
create policy card_holder_update_card_seat on public.card_holder
  for update to authenticated using (public.can_use_cardholder_contacts(true)) with check (public.can_use_cardholder_contacts(true));
create policy card_holder_delete_card_seat on public.card_holder
  for delete to authenticated using (public.can_use_cardholder_contacts(true));

-- 4. Table privileges -----------------------------------------------------------------------------------------------
-- (the named role ai_readonly_reader keeps its SELECT on intercompany_transfer, pni_statement and promise_to_pay: REVOKE ...
--  FROM public / anon never touches a grant made to a named role)
revoke all on public.bed_lease_payout_obligation, public.bed_lease_payout_payment, public.bed_lease_payout_rate,
              public.billing_exception, public.card_holder, public.intercompany_transfer, public.mastercare_remittance,
              public.mastercare_report_dispatch, public.pni_statement, public.pni_transaction, public.promise_to_pay
  from public, anon;
revoke truncate, references, trigger on public.bed_lease_payout_obligation, public.bed_lease_payout_payment,
              public.bed_lease_payout_rate, public.billing_exception, public.card_holder, public.intercompany_transfer,
              public.mastercare_remittance, public.mastercare_report_dispatch, public.pni_statement, public.pni_transaction,
              public.promise_to_pay
  from authenticated;

-- 5. Self-check: the migration refuses to commit unless the end state is what this file says -------------------------
do $check$
declare t text; v_n int;
begin
  foreach t in array array['bed_lease_payout_obligation','bed_lease_payout_payment','bed_lease_payout_rate','billing_exception',
                           'card_holder','intercompany_transfer','mastercare_remittance','mastercare_report_dispatch',
                           'pni_statement','pni_transaction','promise_to_pay'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'row level security is not enabled on %', t;
    end if;
    select count(*) into v_n from pg_policy where polrelid = ('public.' || t)::regclass;
    if v_n < 4 then raise exception 'expected 4 policies on %, found %', t, v_n; end if;
    if has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger') then
      raise exception 'anon still holds a privilege on %', t;
    end if;
    if has_table_privilege('authenticated', 'public.' || t, 'truncate') or has_table_privilege('authenticated', 'public.' || t, 'references')
       or has_table_privilege('authenticated', 'public.' || t, 'trigger') then
      raise exception 'authenticated still holds truncate/references/trigger on %', t;
    end if;
  end loop;
  -- placement agents are read only: the widened gate appears in the SELECT policy of exactly the three tables
  select count(*) into v_n
    from pg_policy p
   where p.polrelid in ('public.pni_statement'::regclass, 'public.pni_transaction'::regclass, 'public.promise_to_pay'::regclass)
     and p.polcmd <> 'r'
     and pg_get_expr(coalesce(p.polqual, p.polwithcheck), p.polrelid) ilike '%can_read_resident_billing_tables%';
  if v_n <> 0 then raise exception 'a write policy uses the placement-agent read gate'; end if;
  -- the AI read-only role keeps what it had
  if not (has_table_privilege('ai_readonly_reader', 'public.intercompany_transfer', 'select')
          and has_table_privilege('ai_readonly_reader', 'public.pni_statement', 'select')
          and has_table_privilege('ai_readonly_reader', 'public.promise_to_pay', 'select')) then
    raise exception 'ai_readonly_reader lost a SELECT grant';
  end if;
  -- the two views now apply the caller's row security
  select count(*) into v_n from pg_class c
   where c.oid in ('public.bed_lease_monthly_owed'::regclass, 'public.v_invoice_remittance_state'::regclass)
     and coalesce((select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), 'off') in ('on', 'true');
  if v_n <> 2 then raise exception 'a view is not security_invoker'; end if;
  if not (select prosecdef from pg_proc where oid = 'public.tg_transport_ride_payout_guard()'::regprocedure) then
    raise exception 'tg_transport_ride_payout_guard is not security definer';
  end if;
  -- the three gates are closed to anon
  if has_function_privilege('anon', 'public.can_use_billing_money_tables()', 'execute')
     or has_function_privilege('anon', 'public.can_read_resident_billing_tables()', 'execute')
     or has_function_privilege('anon', 'public.can_use_bed_lease_payouts()', 'execute') then
    raise exception 'anon can execute a gate function';
  end if;
end $check$;
