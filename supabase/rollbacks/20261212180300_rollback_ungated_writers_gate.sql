-- Rollback of 20261212180300_ungated_writers_gate.sql: puts the six functions back to live's bodies and grants as read on 2026-12-12.
-- (list_internal_chat_users goes back to LANGUAGE sql; line endings are LF where live had CRLF.) Not a migration: lives outside supabase/migrations.

create or replace function public.sync_resident_billing_flags(p_resident_id uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $fn$
DECLARE v_count integer;
BEGIN
  -- May run more than once per transaction (the hold trigger fires per row).
  CREATE TEMP TABLE IF NOT EXISTS _want (resident_id uuid, rule_key text) ON COMMIT DROP;
  DELETE FROM _want WHERE true;   -- was a bare DELETE: the API login (authenticator) loads the safeupdate extension, which refuses it

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'ceps' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND (bp.billing_contact_email ILIKE '%cepsonline.org%' OR bp.billing_contact_name ILIKE '%CEPS%')
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'charity' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND bp.payer_name = 'Charity (Subsidy)'
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT h.resident_id, 'out_of_facility' FROM resident_hold_event h
   WHERE h.status = 'active'
     AND (p_resident_id IS NULL OR h.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT bp.resident_id, 'rate_exception' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active AND bp.rate_exception
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);

  INSERT INTO _want
  SELECT DISTINCT a.resident_id,
         CASE WHEN a.method_kind ILIKE '%ach%' OR a.method_kind ILIKE '%bank%'
              THEN 'autopay_ach' ELSE 'autopay_cc' END
    FROM resident_autopay a
   WHERE a.status = 'active'
     AND (p_resident_id IS NULL OR a.resident_id = p_resident_id);

  -- Income status ladder. The UI (IncomeSetupSection) writes:
  --   not_started, packet_in_progress, submitted_to_payee, approved, established,
  --   declined_temp.  'established' and 'packet_in_progress' were previously
  --   unmapped, so marking a resident Established left "No Income Yet" stuck on.
  --   Legacy ssi_* values are still honored for older records.
  --   'no_income' / 'na' suppress the group entirely.
  INSERT INTO _want
  SELECT r.id,
    CASE
      WHEN r.income_setup_status IN ('approved','established') THEN 'income_established'
      WHEN r.income_setup_status = 'submitted_to_payee' THEN 'income_ceps_pending'
      WHEN r.income_setup_status IN ('packet_in_progress','needs_ssi_application',
                                     'ssi_applied','ssi_approved','payee_service_needed')
           THEN 'income_in_process'
      WHEN COALESCE(r.income_setup_status,'') NOT IN ('no_income','na')
           AND EXISTS (SELECT 1 FROM billing_profile b
                        WHERE b.resident_id = r.id AND b.billing_active
                          AND coalesce(b.is_soft_deleted,false)=false
                          AND b.payer_name = 'Charity (Subsidy)')
           THEN 'income_none'
    END
  FROM resident r
  WHERE coalesce(r.is_soft_deleted,false)=false
    AND (p_resident_id IS NULL OR r.id = p_resident_id);

  DELETE FROM _want WHERE rule_key IS NULL;

  -- Only the rule keys computed above. Other derived flags (e.g. 'payment_plan',
  -- kept by sync_payment_plan_billing_flag()) belong to their own sync.
  DELETE FROM resident_billing_flag rbf
   USING billing_flag bf
   WHERE rbf.billing_flag_id = bf.id
     AND rbf.source = 'derived'
     AND rbf.dismissed_at IS NULL          -- dismissed rows are history: never deleted
     AND bf.derived_rule_key IN ('ceps','charity','out_of_facility','rate_exception',
                                 'autopay_ach','autopay_cc',
                                 'income_established','income_ceps_pending',
                                 'income_in_process','income_none')
     AND (p_resident_id IS NULL OR rbf.resident_id = p_resident_id)
     AND NOT EXISTS (SELECT 1 FROM _want w
                      WHERE w.resident_id = rbf.resident_id AND w.rule_key = bf.derived_rule_key);

  -- A dismissed row is never deleted above. An ACTIVE row always blocks a new one
  -- (one active row per resident and flag, resident_billing_flag_active_uq). A
  -- DISMISSED row blocks too, except a dismissed Out of Facility row made BEFORE the
  -- start of the current active hold: that dismissal belonged to an earlier hold.
  INSERT INTO resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source, created_by)
  SELECT DISTINCT w.resident_id, bf.id, bf.name, bf.group_key, 'derived', 'system'
    FROM _want w
    JOIN billing_flag bf ON bf.derived_rule_key = w.rule_key AND bf.is_active
   WHERE NOT EXISTS (SELECT 1 FROM resident_billing_flag x
                      WHERE x.resident_id = w.resident_id AND x.billing_flag_id = bf.id
                        AND (x.dismissed_at IS NULL
                             OR w.rule_key <> 'out_of_facility'
                             OR x.dismissed_at >= (SELECT max(h.hold_start) FROM resident_hold_event h
                                                    WHERE h.resident_id = w.resident_id
                                                      AND h.status = 'active')));

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $fn$;

create or replace function public.ensure_mc_lt_billing_on_wrap(p_resident_id uuid, p_wrap_date date, p_mc_rate numeric)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_recup_alias_id uuid; v_lt_alias_id uuid; v_lt_alias_name text; v_existing_lt uuid;
  v_recup_ended int := 0; v_new_profile_id uuid; v_gen jsonb;
  v_catchup_created int := 0; v_catchup_invoices jsonb := '[]'::jsonb;
  v_today date := (now() at time zone 'America/Los_Angeles')::date; v_next date;
begin
  if p_resident_id is null then raise exception 'p_resident_id is required'; end if;
  if p_wrap_date is null then raise exception 'p_wrap_date is required'; end if;
  if p_mc_rate is null or p_mc_rate <= 0 then raise exception 'p_mc_rate must be greater than zero'; end if;
  select id into v_recup_alias_id from public.payer_alias where canonical = 'mastercare_recuperative';
  select id, alias into v_lt_alias_id, v_lt_alias_name from public.payer_alias where canonical = 'mastercare_long_term';
  if v_lt_alias_id is null then raise exception 'payer_alias mastercare_long_term not found'; end if;
  -- Idempotent short-circuit: ANY active MC-LT profile means the resident is already
  -- being billed MC Long-Term (profiles can be restarted after the wrap date, so a
  -- start_date <= wrap_date test would false-negative and create a duplicate).
  select id into v_existing_lt from public.billing_profile
   where resident_id = p_resident_id and payer_alias_id = v_lt_alias_id and status = 'active' limit 1;
  if v_existing_lt is not null then
    return jsonb_build_object('already_billing', true, 'billing_profile_id', v_existing_lt); end if;
  if v_recup_alias_id is not null then
    update public.billing_profile set status = 'ended', recurring_enabled = false, billing_active = false,
           end_date = p_wrap_date - 1, updated_at = now()
     where resident_id = p_resident_id and payer_alias_id = v_recup_alias_id and status = 'active';
    get diagnostics v_recup_ended = row_count;
  end if;
  insert into public.billing_profile (resident_id, payer_alias_id, payer_name, billing_type, status,
    billing_active, recurring_enabled, recurring_frequency, start_date, rate_type, rate_amount, pay_terms)
  values (p_resident_id, v_lt_alias_id, v_lt_alias_name, 'long_term', 'active', true, true,
    'monthly', p_wrap_date, 'monthly', p_mc_rate, 'net_45') returning id into v_new_profile_id;
  loop
    select next_invoice_date into v_next from public.billing_profile where id = v_new_profile_id;
    exit when v_next is null or v_next > v_today;
    v_gen := public.generate_invoices_for_profile(v_new_profile_id);
    exit when coalesce((v_gen->>'created')::boolean, false) is not true;
    v_catchup_created := v_catchup_created + 1;
    v_catchup_invoices := v_catchup_invoices || jsonb_build_array(v_gen);
  end loop;
  return jsonb_build_object('already_billing', false, 'recup_profile_ended', v_recup_ended > 0,
    'billing_profile_id', v_new_profile_id, 'catchup_runs', v_catchup_created, 'catchup_invoices', v_catchup_invoices);
end; $fn$;

create or replace function public.save_insurance_mailing_address(p_policy_id uuid, p_mailing_address text, p_source text, p_saved_by text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare v_policy record; v_resolved int := 0; v_addr text; v_src text;
begin
  v_addr := nullif(trim(coalesce(p_mailing_address, '')), '');
  if v_addr is null then
    -- No address entered: do NOT touch the policy or the alert.
    return jsonb_build_object('ok', false, 'error', 'A mailing address is required before the alert can clear.');
  end if;

  v_src := case when lower(coalesce(p_source, '')) = 'other' then 'other' else 'home' end;

  update public.insurance_policy
  set mailing_address = v_addr,
      mailing_address_source = v_src,
      address_verified_at = now(),
      address_verified_by = coalesce(nullif(trim(p_saved_by), ''), 'unknown'),
      updated_at = now()
  where id = p_policy_id
  returning * into v_policy;

  if v_policy.id is null then
    return jsonb_build_object('ok', false, 'error', 'policy not found');
  end if;

  update public.system_alert
  set resolved_at = now(),
      resolved_by = coalesce(nullif(trim(p_saved_by), ''), 'unknown'),
      resolved_notes = 'Medi-Cal mailing address saved (' || v_src || ') by ' ||
                       coalesce(nullif(trim(p_saved_by), ''), 'unknown') || ' via Insurance tab.',
      updated_at = now()
  where context_key = 'medi_cal_addr_' || p_policy_id::text
    and alert_type = 'medi_cal_address_verify'
    and alert_domain = 'insurance'
    and resolved_at is null;
  get diagnostics v_resolved = row_count;

  return jsonb_build_object(
    'ok', true,
    'policy_id', v_policy.id,
    'mailing_address', v_policy.mailing_address,
    'mailing_address_source', v_policy.mailing_address_source,
    'address_verified_at', v_policy.address_verified_at,
    'address_verified_by', v_policy.address_verified_by,
    'alerts_resolved', v_resolved
  );
end;
$fn$;

create or replace function public.list_internal_chat_users()
returns jsonb
language sql
security definer
set search_path to 'public'
as $fn$
  select jsonb_build_object('users', coalesce(jsonb_agg(u order by u->>'email'), '[]'::jsonb))
  from (
    select jsonb_build_object(
      'id', id, 'email', email,
      'first_name', first_name, 'last_name', last_name,
      'full_name', nullif(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ''),
      'display_name', display_name,
      'profile_picture_url', profile_photo_url,
      'department', department,
      'inbox_email', inbox_email
    ) as u
    from user_profile
    where coalesce(is_active, true)
  ) rows;
$fn$;

revoke all on function public.sync_resident_billing_flags(uuid) from public, anon;
revoke all on function public.ensure_mc_lt_billing_on_wrap(uuid, date, numeric) from public, anon;
revoke all on function public.save_insurance_mailing_address(uuid, text, text, text) from public, anon;
revoke all on function public.list_internal_chat_users() from public, anon;
grant execute on function public.sync_resident_billing_flags(uuid) to authenticated, service_role;
grant execute on function public.ensure_mc_lt_billing_on_wrap(uuid, date, numeric) to authenticated, service_role;
grant execute on function public.save_insurance_mailing_address(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.list_internal_chat_users() to authenticated, service_role;
-- the two closed functions go back to what live had: signed-in logins could call them.
grant execute on function public.ensure_pay_periods(integer) to authenticated, service_role;
grant execute on function public.record_email_delivery_event(text, text, text, text, text, text, text, timestamp with time zone, jsonb) to authenticated, service_role;
