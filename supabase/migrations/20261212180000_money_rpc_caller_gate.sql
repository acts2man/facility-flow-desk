-- Money-moving RPCs: the CALLER is now checked (security audit 2026-12-12, finding B1).
--
-- THE DEFECT (read from live 2026-12-12, project ntkmjjfjlipdqxkykrtw). Eighteen SECURITY DEFINER functions in `public`
-- change payments, deposit matching, invoice numbers, collections or the remittance match, are EXECUTE-able by every
-- signed-in login, and their bodies test nobody. A definer function ignores row security, so the gates added to the
-- money tables by #1240 (`can_use_billing_money_tables()`) and to the invoice / profile tables (`can_write_billing_data()`)
-- do not apply to them. Any active login - a caregiver, a placement agent, an Administrator Overseer - could call
-- `edit_payment_amount` and change what a resident paid, call `unreconcile_deposit` and un-match a bank deposit, or
-- `reconcile_deposit_to_payment(s)` and match one. `docs/agent/SECURITY_REVIEW_BACKLOG.md` item 9 recorded two of them on
-- 2026-11-28 and left them for "its own review"; this is that review, widened to the whole family.
--
-- WHAT THIS CHANGES. No function body is edited. Two mechanisms, chosen by who legitimately calls each function
-- (callers read from the repo, from `cron.job` and from `pg_proc.prosrc`, 2026-12-12):
--
--   A. SERVER-ONLY functions: EXECUTE is revoked from PUBLIC, anon and authenticated. They keep postgres (cron, and the
--      definer trigger functions that call them, which run as the owner) and service_role (the pay-portal and
--      stripe-webhook edge functions). No client code calls any of them.
--        apply_cash_allocation, apply_cash_allocation_pni, cascade_payment_to_oldest,
--        anchor_usage_based_next_invoice_date, reconcile_billing_dates, reconcile_billing_gaps,
--        resolve_promises_to_pay, build_collections_worklist, stage_mastercare_weekly_report, record_portal_payment
--
--   B. CLIENT-CALLED functions: the original is renamed to `<name>__impl` (same oid, same body byte for byte, EXECUTE
--      revoked from everyone but its owner) and a thin SECURITY DEFINER wrapper with the ORIGINAL name, argument names,
--      defaults and return type is created in its place. The wrapper asks `public.money_rpc_caller_ok(scope)` first and
--      raises 42501 if the answer is no, then calls the original. Callers (`rpc('edit_payment_amount')`, the invoker
--      `generate_*` functions that call `claim_invoice_number`) are unchanged.
--        scope 'money' = can_use_billing_money_tables()  (the table gate of #1240):
--            edit_payment_amount, unreconcile_deposit, reconcile_deposit_to_payment, reconcile_deposit_to_payments,
--            match_mastercare_remittance, run_collections_automation
--        scope 'write' = can_write_billing_data()        (the invoice / billing-profile write gate):
--            claim_invoice_number (both overloads)
--
-- WHO PASSES. A signed-in caller must pass the gate for the scope. A caller with no signed-in user passes only when it is
-- the service_role JWT, or the session is postgres / supabase_admin (pg_cron, the SQL editor, migrations). Anon cannot
-- execute any of these (it never could). Nothing here widens anyone; every seat that can use these screens today is in
-- the gate (finance seats, accounting_manager, resident_services_coordinator, the three full-access roles, the Finance /
-- Bank Activity tab grants, and a platform admin with no functional role).
--
-- NOT CHANGED, ON PURPOSE (listed in the audit, each needs an owner decision): Bed Lease RPCs (owner decision: no write
-- gate, reaching the route is the access), sync_resident_billing_flags and ensure_mc_lt_billing_on_wrap (called from
-- resident screens that more roles reach), the read-only report functions, ensure_pay_periods.
--
-- Rollback: supabase/rollbacks/20261212180000_rollback_money_rpc_caller_gate.sql
-- Proof:    bash scripts/verify-money-rpc-gate-sql.sh (throwaway PostgreSQL, real anon / authenticated / service_role)

-- ---------------------------------------------------------------------------------------------------------------------
-- The one decision function. SECURITY INVOKER and not executable by any client role: only the definer wrappers below
-- (running as the owner) call it, so a browser cannot probe it and it adds no callable surface.
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.money_rpc_caller_ok(p_scope text)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select case
    when auth.uid() is not null then
      case p_scope
        when 'money' then coalesce(public.can_use_billing_money_tables(), false)
        when 'write' then coalesce(public.can_write_billing_data(), false)
        else false
      end
    else coalesce(auth.role(), '') = 'service_role'
         or session_user in ('postgres', 'supabase_admin')
  end;
$$;

revoke all on function public.money_rpc_caller_ok(text) from public, anon, authenticated;

comment on function public.money_rpc_caller_ok(text) is
  'Caller gate for the wrapped money RPCs (security audit 2026-12-12). scope money = can_use_billing_money_tables(), '
  'write = can_write_billing_data(); no signed-in user passes only for service_role or a postgres / supabase_admin session.';

-- ---------------------------------------------------------------------------------------------------------------------
-- A. Server-only functions: close the door to every client role.
-- ---------------------------------------------------------------------------------------------------------------------
revoke all on function public.apply_cash_allocation(uuid) from public, anon, authenticated;
revoke all on function public.apply_cash_allocation_pni(uuid) from public, anon, authenticated;
revoke all on function public.cascade_payment_to_oldest(uuid, boolean) from public, anon, authenticated;
revoke all on function public.anchor_usage_based_next_invoice_date(uuid, date, boolean) from public, anon, authenticated;
revoke all on function public.reconcile_billing_dates(date, text) from public, anon, authenticated;
revoke all on function public.reconcile_billing_gaps(date, text, integer) from public, anon, authenticated;
revoke all on function public.resolve_promises_to_pay(date, integer, boolean) from public, anon, authenticated;
revoke all on function public.build_collections_worklist(date, boolean) from public, anon, authenticated;
revoke all on function public.stage_mastercare_weekly_report(boolean) from public, anon, authenticated;
revoke all on function public.record_portal_payment(jsonb, numeric, text, text, date, text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- B. Client-called functions: rename the original, put a gated wrapper under the original name.
-- ---------------------------------------------------------------------------------------------------------------------

-- edit_payment_amount ------------------------------------------------------------------------------------------------
alter function public.edit_payment_amount(uuid, numeric, text) rename to edit_payment_amount__impl;
revoke all on function public.edit_payment_amount__impl(uuid, numeric, text) from public, anon, authenticated, service_role;

create function public.edit_payment_amount(p_payment_id uuid, p_new_amount numeric, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to edit a payment amount' using errcode = '42501';
  end if;
  return public.edit_payment_amount__impl(p_payment_id, p_new_amount, p_reason);
end;
$$;
revoke all on function public.edit_payment_amount(uuid, numeric, text) from public, anon;
grant execute on function public.edit_payment_amount(uuid, numeric, text) to authenticated, service_role;

-- unreconcile_deposit ------------------------------------------------------------------------------------------------
alter function public.unreconcile_deposit(uuid) rename to unreconcile_deposit__impl;
revoke all on function public.unreconcile_deposit__impl(uuid) from public, anon, authenticated, service_role;

create function public.unreconcile_deposit(p_deposit_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to un-reconcile a deposit' using errcode = '42501';
  end if;
  return public.unreconcile_deposit__impl(p_deposit_id);
end;
$$;
revoke all on function public.unreconcile_deposit(uuid) from public, anon;
grant execute on function public.unreconcile_deposit(uuid) to authenticated, service_role;

-- reconcile_deposit_to_payment ---------------------------------------------------------------------------------------
alter function public.reconcile_deposit_to_payment(uuid, uuid) rename to reconcile_deposit_to_payment__impl;
revoke all on function public.reconcile_deposit_to_payment__impl(uuid, uuid) from public, anon, authenticated, service_role;

create function public.reconcile_deposit_to_payment(p_deposit_id uuid, p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to match a deposit' using errcode = '42501';
  end if;
  return public.reconcile_deposit_to_payment__impl(p_deposit_id, p_payment_id);
end;
$$;
revoke all on function public.reconcile_deposit_to_payment(uuid, uuid) from public, anon;
grant execute on function public.reconcile_deposit_to_payment(uuid, uuid) to authenticated, service_role;

-- reconcile_deposit_to_payments --------------------------------------------------------------------------------------
alter function public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]) rename to reconcile_deposit_to_payments__impl;
revoke all on function public.reconcile_deposit_to_payments__impl(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;

create function public.reconcile_deposit_to_payments(
  p_deposit_id uuid, p_payment_ids uuid[], p_pni_transaction_ids uuid[] default '{}'::uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to match a deposit' using errcode = '42501';
  end if;
  return public.reconcile_deposit_to_payments__impl(p_deposit_id, p_payment_ids, p_pni_transaction_ids);
end;
$$;
revoke all on function public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.reconcile_deposit_to_payments(uuid, uuid[], uuid[]) to authenticated, service_role;

-- match_mastercare_remittance ----------------------------------------------------------------------------------------
alter function public.match_mastercare_remittance() rename to match_mastercare_remittance__impl;
revoke all on function public.match_mastercare_remittance__impl() from public, anon, authenticated, service_role;

create function public.match_mastercare_remittance()
returns table(matched integer, review integer, unmatched integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to match remittances' using errcode = '42501';
  end if;
  return query select * from public.match_mastercare_remittance__impl();
end;
$$;
revoke all on function public.match_mastercare_remittance() from public, anon;
grant execute on function public.match_mastercare_remittance() to authenticated, service_role;

-- run_collections_automation -----------------------------------------------------------------------------------------
alter function public.run_collections_automation() rename to run_collections_automation__impl;
revoke all on function public.run_collections_automation__impl() from public, anon, authenticated, service_role;

create function public.run_collections_automation()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to run the collections sweep' using errcode = '42501';
  end if;
  return public.run_collections_automation__impl();
end;
$$;
revoke all on function public.run_collections_automation() from public, anon;
grant execute on function public.run_collections_automation() to authenticated, service_role;

-- claim_invoice_number (short overload: next number for an LLC) ------------------------------------------------------
alter function public.claim_invoice_number(text, integer) rename to claim_invoice_number__impl;
revoke all on function public.claim_invoice_number__impl(text, integer) from public, anon, authenticated, service_role;

create function public.claim_invoice_number(p_llc_id text, p_year integer default null)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('write') then
    raise exception 'not authorized to claim an invoice number' using errcode = '42501';
  end if;
  return public.claim_invoice_number__impl(p_llc_id, p_year);
end;
$$;
revoke all on function public.claim_invoice_number(text, integer) from public, anon;
grant execute on function public.claim_invoice_number(text, integer) to authenticated, service_role;

-- claim_invoice_number (long overload: creates the draft invoice) ----------------------------------------------------
alter function public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text) rename to claim_invoice_number__impl;
revoke all on function public.claim_invoice_number__impl(uuid, uuid, date, uuid, uuid, uuid, date, date, text)
  from public, anon, authenticated, service_role;

create function public.claim_invoice_number(
  p_facility_id uuid, p_customer_id uuid, p_date date default current_date, p_resident_id uuid default null,
  p_billing_profile_id uuid default null, p_payer_alias_id uuid default null, p_period_start date default null,
  p_period_end date default null, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.money_rpc_caller_ok('write') then
    raise exception 'not authorized to claim an invoice number' using errcode = '42501';
  end if;
  return public.claim_invoice_number__impl(p_facility_id, p_customer_id, p_date, p_resident_id, p_billing_profile_id,
                                           p_payer_alias_id, p_period_start, p_period_end, p_notes);
end;
$$;
revoke all on function public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text) from public, anon;
grant execute on function public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text) to authenticated, service_role;

comment on function public.claim_invoice_number(uuid, uuid, date, uuid, uuid, uuid, date, date, text) is
  'Claims the next per-LLC invoice number ({CODE}-INV-{YYYY}-{NNNN}) and creates a status=draft accounting_invoice; returns jsonb {id, invoice_number, ...}. '
  'Replaces the deleted Base44 claimInvoiceNumber. Serialized by advisory lock and backstopped by the partial unique index accounting_invoice_llc_number_live_uq. '
  'Caller gate (2026-12-12): can_write_billing_data() via money_rpc_caller_ok(''write''); the original body is claim_invoice_number__impl.';

-- ---------------------------------------------------------------------------------------------------------------------
-- Self-check: the transaction aborts (and nothing is applied) unless the end state is exactly what is described above.
-- ---------------------------------------------------------------------------------------------------------------------
do $$
declare
  r record;
  v_n int;
begin
  -- Every wrapper exists under the original name, is SECURITY DEFINER, and no client role can reach its __impl.
  for r in
    select p.oid, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('edit_payment_amount','unreconcile_deposit','reconcile_deposit_to_payment',
                         'reconcile_deposit_to_payments','match_mastercare_remittance','run_collections_automation',
                         'claim_invoice_number')
  loop
    if not (select prosecdef from pg_proc where oid = r.oid) then
      raise exception 'wrapper % is not security definer', r.oid::regprocedure;
    end if;
    if has_function_privilege('anon', r.oid, 'execute') then
      raise exception 'anon can still execute %', r.oid::regprocedure;
    end if;
    if not has_function_privilege('authenticated', r.oid, 'execute') then
      raise exception 'authenticated lost execute on wrapper %', r.oid::regprocedure;
    end if;
    if position('money_rpc_caller_ok' in (select prosrc from pg_proc where oid = r.oid)) = 0 then
      raise exception 'wrapper % does not call the gate', r.oid::regprocedure;
    end if;
  end loop;

  select count(*) into v_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like '%\_\_impl' escape '\'
     and p.proname in ('edit_payment_amount__impl','unreconcile_deposit__impl','reconcile_deposit_to_payment__impl',
                       'reconcile_deposit_to_payments__impl','match_mastercare_remittance__impl',
                       'run_collections_automation__impl','claim_invoice_number__impl')
     and not (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
              or has_function_privilege('service_role', p.oid, 'execute'));
  if v_n <> 8 then
    raise exception 'expected 8 locked __impl functions (7 names, claim_invoice_number twice), found %', v_n;
  end if;

  -- Every server-only function is closed to anon and authenticated, still open to service_role.
  for r in
    select p.oid
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('apply_cash_allocation','apply_cash_allocation_pni','cascade_payment_to_oldest',
                         'anchor_usage_based_next_invoice_date','reconcile_billing_dates','reconcile_billing_gaps',
                         'resolve_promises_to_pay','build_collections_worklist','stage_mastercare_weekly_report',
                         'record_portal_payment')
  loop
    if has_function_privilege('anon', r.oid, 'execute') or has_function_privilege('authenticated', r.oid, 'execute') then
      raise exception 'server-only function % is still executable by a client role', r.oid::regprocedure;
    end if;
    if not has_function_privilege('service_role', r.oid, 'execute') then
      raise exception 'server-only function % lost service_role execute', r.oid::regprocedure;
    end if;
  end loop;
end
$$;

notify pgrst, 'reload schema';
