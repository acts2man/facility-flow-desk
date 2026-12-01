-- `suggest_billing_rate` gets a server-side authorization check. It had none.
--
-- WHAT IT IS. One caller: the Resident Reactivation wizard
-- (src/components/residents/ReactivateResidentDialog.jsx) fires it per payer row to PREFILL a monthly rate. It returns
-- that resident's last full-month invoice total and the invoice number it came from.
--
-- WHAT WAS WRONG. It is SECURITY DEFINER and, until 20261123011500, carried PostgreSQL's default
-- `GRANT EXECUTE TO PUBLIC`, so `anon` could call it: a definer function with no gate is a hole straight through RLS.
-- That grant is now revoked. What remained is that it still has **no authorization check of its own**, so any
-- signed-in login - a caregiver, a placement agent - could ask it for any resident's rate.
--
-- WHAT THIS CHANGES, AND WHAT IT HONESTLY DOES NOT.
--   * It adds the check. An unprivileged signed-in caller is now refused (42501) instead of served.
--   * It does NOT close the underlying exposure, and this migration does not pretend to. `billing_profile`,
--     `accounting_invoice` and `payer_alias` each carry RLS with a single policy `authenticated_all` whose predicate is
--     literally `true`, so any signed-in login can still read the same figures straight from those tables
--     (`select total from accounting_invoice where resident_id = ...`). Measured on live 2026-11-23. That open-RLS
--     architecture is a protected, owner-level decision already written up in docs/agent/SECURITY_REVIEW_BACKLOG.md,
--     and it is recorded as a follow-up rather than changed here. The gate is correctness and defence in depth: a
--     SECURITY DEFINER function should not be the widest door in the building.
--   * `anon` stays blocked, by the revoked grant AND now by the check (anon has no auth.uid()).
--
-- WHY NOT `has_finance_access()` ALONE. That is the established finance predicate (platform admin, the `accounting`
-- department, or a current `finance_access_grant`), and on live today all six active logins that may reactivate a
-- resident happen to pass it. But that is a coincidence of who currently holds which department, not a property of the
-- workflow: a new resident-services coordinator added without the `accounting` department would pass
-- `reactivate_resident`'s own gate, open the wizard, and get "Rate lookup failed" on every row. So the predicate is
-- finance access **or** the same seat test `reactivate_resident` already enforces for the one workflow that calls this.
--
-- That second arm grants nothing new. Those seats already type the rate into that dialog and `reactivate_resident`
-- writes it to `billing_profile` for them; a prefill of the figure they are about to enter is strictly less than the
-- write they already hold.

create or replace function public.can_suggest_billing_rate() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  -- Finance access: the established predicate, unchanged and not re-implemented here.
  select public.has_finance_access()
  -- or the seat that runs the one workflow which calls this, exactly as reactivate_resident tests it.
     or exists (
       select 1 from public.user_profile up
        where up.id = auth.uid() and up.is_active = true
          and (up.is_admin = true
               or up.role in ('admin', 'app_manager')
               or up.department in ('admin', 'resident_services'))
     );
$fn$;
revoke all on function public.can_suggest_billing_rate() from public, anon;
grant execute on function public.can_suggest_billing_rate() to authenticated, service_role;

comment on function public.can_suggest_billing_rate() is
  'Who may read a resident''s suggested billing rate: finance access (has_finance_access()), or the seat that may reactivate a resident, which is the only workflow that calls suggest_billing_rate. Server-side only; it reads auth.uid() and never a client-supplied role or id.';

-- The function itself: the live body, with the gate added as its first statement and NOTHING else changed. The proof
-- substitutes the added lines back out and asserts the result is byte-identical to what live was running
-- (md5 0ec60d3266f625682f537dbd32c6e337, 1477 bytes, read from live on 2026-11-23).
create or replace function public.suggest_billing_rate(p_resident_id uuid, p_payer_alias_id uuid) returns jsonb
language plpgsql security definer set search_path to 'public' as $fn$
declare v_ids uuid[]; v_rate numeric; v_src text; v_n int;
begin
  if not public.can_suggest_billing_rate() then
    raise exception 'Not authorized: a suggested billing rate is for finance or resident services only.'
      using errcode = '42501';
  end if;
  select array_agg(id) into v_ids from billing_profile
   where resident_id = p_resident_id and payer_alias_id = p_payer_alias_id and is_soft_deleted = false;
  if v_ids is null then
    return jsonb_build_object('rate', null, 'requires_manual_entry', true,
      'source', 'No prior billing profile for this payer.');
  end if;

  select count(*) into v_n from accounting_invoice
   where resident_id = p_resident_id and billing_profile_id = any(v_ids) and is_soft_deleted = false
     and period_start = date_trunc('month', period_start)::date
     and period_end   = (date_trunc('month', period_start) + interval '1 month - 1 day')::date;

  select total, 'Invoice ' || number || ' (' || period_start || ' to ' || period_end || ')'
    into v_rate, v_src
   from accounting_invoice
   where resident_id = p_resident_id and billing_profile_id = any(v_ids) and is_soft_deleted = false
     and period_start = date_trunc('month', period_start)::date
     and period_end   = (date_trunc('month', period_start) + interval '1 month - 1 day')::date
   order by period_end desc limit 1;

  if v_rate is null then
    return jsonb_build_object('rate', null, 'requires_manual_entry', true,
      'source', 'No full-month invoice history found. Enter the rate manually.');
  end if;
  return jsonb_build_object('rate', v_rate, 'requires_manual_entry', false,
    'source', v_src, 'full_month_invoices_found', v_n);
end $fn$;

revoke all on function public.suggest_billing_rate(uuid, uuid) from public, anon;
grant execute on function public.suggest_billing_rate(uuid, uuid) to authenticated, service_role;
