-- ============================================================================
-- ensure_mc_lt_billing_on_wrap — auto-transition a wrapped resident from MC
-- Recuperative to MC Long-Term billing, with immediate catch-up invoicing.
-- ============================================================================
-- Called from the bed-lease payout "Mark as Wrapped" action (WrapResidentModal
-- → wrap_bed_lease_resident), right after that RPC creates the wrapped
-- bed_lease_payout_rate row. This function is intentionally separate from
-- wrap_bed_lease_resident: it owns the BillingProfile side only, never the
-- payout-rate/obligation bookkeeping.
--
-- IDEMPOTENT — safe to call more than once for the same wrap:
--   * If an active MC Long-Term profile already covers p_wrap_date, this is a
--     no-op and returns {"already_billing": true}.
--   * Otherwise it does up to three things, each individually a no-op if
--     already done:
--       1. Ends the resident's active MC Recuperative profile (status
--          'ended', recurring off, billing_active false, end_date =
--          p_wrap_date - 1). Skipped if none is active.
--       2. Creates the MC Long-Term profile (status active, recurring on,
--          start_date = p_wrap_date, rate_amount = p_mc_rate, rate_type
--          'monthly', pay_terms net_45). next_invoice_date is NOT set by
--          hand — trg_anchor_usage_based_on_insert (the "#701" trigger)
--          anchors it to the first unbilled period automatically on insert.
--       3. Calls generate_invoices_for_profile() in a loop until it stops
--          creating invoices, so the wrap→today catch-up bills immediately
--          instead of waiting on the next run of run-recurring-billing-daily.
--          generate_invoices_for_profile() already respects the roll-forward
--          guard (it only advances next_invoice_date once every segment in a
--          period is covered), so looping here is safe.
--
-- Never touches Resident.llc_id / assigned_facility_id (no assignment
-- change happens on a wrap) and never sets next_invoice_date directly.
-- ============================================================================

create or replace function public.ensure_mc_lt_billing_on_wrap(
  p_resident_id uuid,
  p_wrap_date date,
  p_mc_rate numeric
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_recup_alias_id uuid;
  v_lt_alias_id     uuid;
  v_lt_alias_name   text;
  v_existing_lt     uuid;
  v_recup_ended     int := 0;
  v_new_profile_id  uuid;
  v_gen             jsonb;
  v_catchup_created int := 0;
  v_catchup_invoices jsonb := '[]'::jsonb;
  v_today           date := (now() at time zone 'America/Los_Angeles')::date;
  v_next            date;
begin
  if p_resident_id is null then
    raise exception 'p_resident_id is required';
  end if;
  if p_wrap_date is null then
    raise exception 'p_wrap_date is required';
  end if;
  if p_mc_rate is null or p_mc_rate <= 0 then
    raise exception 'p_mc_rate must be greater than zero';
  end if;

  select id into v_recup_alias_id from public.payer_alias where canonical = 'mastercare_recuperative';
  select id, alias into v_lt_alias_id, v_lt_alias_name from public.payer_alias where canonical = 'mastercare_long_term';
  if v_lt_alias_id is null then
    raise exception 'payer_alias mastercare_long_term not found';
  end if;

  -- ── Idempotent short-circuit: already has an active MC-LT profile ─────────
  -- Any active MC-LT profile means already billing — a start_date test would
  -- false-negative for a resident whose MC-LT profile was legitimately
  -- restarted AFTER the wrap date (continuous billing, new profile row),
  -- and this function would then create a duplicate profile.
  select id into v_existing_lt
    from public.billing_profile
   where resident_id = p_resident_id
     and payer_alias_id = v_lt_alias_id
     and status = 'active'
   limit 1;

  if v_existing_lt is not null then
    return jsonb_build_object('already_billing', true, 'billing_profile_id', v_existing_lt);
  end if;

  -- ── 1. End the active MC Recuperative profile, if any ─────────────────────
  if v_recup_alias_id is not null then
    update public.billing_profile
       set status = 'ended',
           recurring_enabled = false,
           billing_active = false,
           end_date = p_wrap_date - 1,
           updated_at = now()
     where resident_id = p_resident_id
       and payer_alias_id = v_recup_alias_id
       and status = 'active';
    get diagnostics v_recup_ended = row_count;
  end if;

  -- ── 2. Create the MC Long-Term profile ─────────────────────────────────────
  -- next_invoice_date is intentionally NOT set here — trg_anchor_usage_based_on_insert
  -- anchors it to the first unbilled period automatically after this insert.
  insert into public.billing_profile (
    resident_id, payer_alias_id, payer_name, billing_type,
    status, billing_active, recurring_enabled, recurring_frequency,
    start_date, rate_type, rate_amount, pay_terms)
  values (
    p_resident_id, v_lt_alias_id, v_lt_alias_name, 'long_term',
    'active', true, true, 'monthly',
    p_wrap_date, 'monthly', p_mc_rate, 'net_45')
  returning id into v_new_profile_id;

  -- ── 3. Catch-up invoicing: generate every unbilled period through today ───
  -- Bounded by v_today, not just "stops creating" — generate_invoices_for_profile
  -- has no upper bound of its own (an ongoing assignment always yields a segment
  -- to bill), so without this check the loop would keep invoicing future
  -- periods indefinitely. Re-select next_invoice_date after each call since
  -- generate_invoices_for_profile advances it on the row directly.
  loop
    select next_invoice_date into v_next from public.billing_profile where id = v_new_profile_id;
    exit when v_next is null or v_next > v_today;
    v_gen := public.generate_invoices_for_profile(v_new_profile_id);
    exit when coalesce((v_gen->>'created')::boolean, false) is not true;
    v_catchup_created := v_catchup_created + 1;
    v_catchup_invoices := v_catchup_invoices || jsonb_build_array(v_gen);
  end loop;

  return jsonb_build_object(
    'already_billing', false,
    'recup_profile_ended', v_recup_ended > 0,
    'billing_profile_id', v_new_profile_id,
    'catchup_runs', v_catchup_created,
    'catchup_invoices', v_catchup_invoices);
end;
$fn$;

comment on function public.ensure_mc_lt_billing_on_wrap(uuid, date, numeric) is
  'Idempotent. Called after wrap_bed_lease_resident from "Mark as Wrapped": ends the active MC Recuperative profile (end_date = wrap date - 1), creates an MC Long-Term profile at the wrap rate (next_invoice_date anchored by trg_anchor_usage_based_on_insert), then loops generate_invoices_for_profile() to bill the wrap→today catch-up immediately. No-op ({already_billing: true}) if an active MC-LT profile already covers the wrap date.';

-- ============================================================================
-- Daily check: a wrapped payout rate with no matching MC-LT billing profile
-- ============================================================================
-- Finds residents with an active wrapped bed_lease_payout_rate (payout_model
-- 'wrapped_loa' or 'wrapped_no_loa') but no active MC Long-Term billing
-- profile whose start_date <= the wrap date — i.e. the "Mark as Wrapped"
-- click never got followed by an ensure_mc_lt_billing_on_wrap() call (client
-- error, retry that never happened, manual DB edit, etc). Raises one
-- self-resolving executive system_alert per resident (idempotent per
-- scheduler rule #10 — one open alert per resident via the partial unique
-- index on system_alert.context_key where resolved_at is null).
create or replace function public.check_wrapped_unbilled_mc_lt()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_lt_alias_id uuid;
  v_n           int := 0;
  v_resolved    int := 0;
  r             record;
begin
  select id into v_lt_alias_id from public.payer_alias where canonical = 'mastercare_long_term';
  if v_lt_alias_id is null then
    return jsonb_build_object('ok', true, 'skipped', 'mastercare_long_term_alias_not_found');
  end if;

  for r in
    select pr.resident_id, pr.effective_start as wrap_date, pr.monthly_payout,
           trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')) as resident_name
      from public.bed_lease_payout_rate pr
      join public.resident res on res.id = pr.resident_id
     where pr.status = 'active'
       and pr.payout_model in ('wrapped_loa', 'wrapped_no_loa')
       and not exists (
         select 1 from public.billing_profile bp
          where bp.resident_id = pr.resident_id
            and bp.payer_alias_id = v_lt_alias_id
            and bp.status = 'active')
  loop
    v_n := v_n + 1;

    insert into public.system_alert (
      alert_type, alert_domain, severity, notify_roles, context_key,
      title, description, action_url, triggered_at, triggered_by_action,
      resident_id, source_entity_type, source_entity_id, escalation_status)
    values (
      'wrapped_unbilled_mc_lt', 'billing', 'critical',
      array['executive_director'],
      'wrapped_unbilled_mc_lt:' || r.resident_id::text,
      'Wrapped resident with no MC Long-Term billing — ' || coalesce(nullif(r.resident_name,''), r.resident_id::text),
      coalesce(nullif(r.resident_name,''), r.resident_id::text) || ' has an active wrapped payout rate ($'
        || to_char(r.monthly_payout, 'FM999999990.00') || '/mo, effective ' || to_char(r.wrap_date,'YYYY-MM-DD')
        || ') but no active MasterCare Long-Term billing profile covering that date. '
        || 'Run ensure_mc_lt_billing_on_wrap() for this resident, or confirm the wrap and correct the billing profile by hand.',
      '/residents/' || r.resident_id::text, now(), 'check_wrapped_unbilled_mc_lt',
      r.resident_id, 'resident', r.resident_id::text, 'none')
    on conflict (context_key) where resolved_at is null
    do update set title = excluded.title, description = excluded.description,
                  triggered_at = now(), updated_at = now();
  end loop;

  update public.system_alert
     set resolved_at = now(), resolved_by = 'system',
         resolved_notes = 'Resident now has an active MC Long-Term billing profile.',
         updated_at = now()
   where alert_type = 'wrapped_unbilled_mc_lt'
     and resolved_at is null
     and context_key not in (
       select 'wrapped_unbilled_mc_lt:' || pr.resident_id::text
         from public.bed_lease_payout_rate pr
        where pr.status = 'active'
          and pr.payout_model in ('wrapped_loa', 'wrapped_no_loa')
          and not exists (
            select 1 from public.billing_profile bp
             where bp.resident_id = pr.resident_id
               and bp.payer_alias_id = v_lt_alias_id
               and bp.status = 'active'));
  get diagnostics v_resolved = row_count;

  return jsonb_build_object('ok', true, 'flagged', v_n, 'alerts_resolved', v_resolved);
end;
$fn$;

comment on function public.check_wrapped_unbilled_mc_lt() is
  'Nightly: flags residents with an active wrapped bed_lease_payout_rate but no active MC Long-Term billing profile covering the wrap date. Raises one self-resolving executive_director system_alert per resident (context_key wrapped_unbilled_mc_lt:<resident_id>). Idempotent.';

create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'check-wrapped-unbilled-mc-lt-daily') then
    perform cron.unschedule('check-wrapped-unbilled-mc-lt-daily');
  end if;
  perform cron.schedule(
    'check-wrapped-unbilled-mc-lt-daily',
    '35 14 * * *',
    $job$ select public.check_wrapped_unbilled_mc_lt(); $job$
  );
end
$$;

notify pgrst, 'reload schema';
