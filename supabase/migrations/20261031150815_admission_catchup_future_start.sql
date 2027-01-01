-- Private-pay admission catch-up: bill from the listed start date even when the
-- activation is run before move-in (owner decision 2026-10-31, option A).
--
-- Incident: George Cortez Chavez (resident 55e8e8ed-…), activated 2026-10-22,
-- move-in 2026-10-23. His Private Pay (Resident's Portion) profile got no
-- prorated admission invoice because the catch-up refused a start date in the
-- future, and next_invoice_date (2026-11-20) would have billed Dec onward only,
-- so Oct 23 – Nov 30 would never have billed. His invoices were created by hand
-- on 2026-10-30 (LLC0010-INV-2026-0113 / -0114). This file creates no invoice.
--
-- Replaced (same signatures; grants are untouched by CREATE OR REPLACE):
--   compute_admission_catchup               the 'start_date is in the future'
--                                           refusal is removed. Nothing else.
--   generate_admission_catchup_for_profile  the 'start_date is in the future'
--                                           refusal is removed. Nothing else.
--   activate_resident                       writes one billing_audit_log row
--                                           (action 'admission_catchup') for
--                                           the primary profile and one for the
--                                           secondary profile, with the full
--                                           catch-up result in field_changes and
--                                           a plain-English note, so a refusal
--                                           is visible instead of silent.
-- Every other guard is kept as it is live: existing_resident_import,
-- move_in_proration_allowed=false, bed-lease private pay, billing_active=false,
-- usage_based, non-void invoices already on the profile, no start_date, no
-- next_invoice_date, prior catch-up, empty window.
--
-- Why the next_invoice_date loop needs no change: it advances the anchor only
-- while it is on or before today. For a future start, the wizard-computed
-- next_invoice_date is on or after the start date (compute_next_invoice_date_
-- from_start never returns a date before its start), so it is already after
-- today and the loop does nothing. The window is then start_date through the
-- day before billing_period_start(next_invoice_date), split month by month as
-- before, and next_invoice_date still points at the first full period.
-- Example: start 2026-11-03, Private Pay 20th_of_month forward -> next invoice
-- 2026-11-20 (bills Dec 1 – Dec 31) -> catch-up 2026-11-03 – 2026-11-30.
--
-- Not touched: run_recurring_billing, reconcile_billing_dates,
-- reconcile_billing_gaps (it only reads profiles whose start_date <= run date,
-- so the removed refusal never reached it), any invoice or profile data.
--
-- Bodies are the live pg_get_functiondef text on 2026-10-31 (CRLF line endings
-- normalised to LF) plus only the lines described above.
-- Proof: supabase/tests/admission_catchup/01_future_start_rollback_test.sql
-- (live, BEGIN … ROLLBACK).

CREATE OR REPLACE FUNCTION public.compute_admission_catchup(p_start_date date, p_next_invoice_date date, p_rate_type text, p_rate_amount numeric, p_recurring_frequency text DEFAULT 'monthly'::text, p_billing_period_direction text DEFAULT 'forward'::text, p_activation_mode text DEFAULT NULL::text, p_move_in_proration_allowed boolean DEFAULT NULL::boolean, p_has_prior_catchup boolean DEFAULT false, p_today date DEFAULT NULL::date, p_alias_name text DEFAULT 'Payer'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_today date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_freq text := coalesce(p_recurring_frequency, 'monthly');
  v_is_reverse boolean := (p_billing_period_direction = 'reverse');
  v_eff date; v_safety int := 0;
  v_next_period_start date; v_catchup_end date;
  v_monthly_rate numeric;
  v_cursor date; v_seg_year int; v_seg_month int; v_seg_month_last int;
  v_seg_month_end date; v_seg_end date; v_seg_days int; v_seg_amount numeric;
  v_segments jsonb := '[]'::jsonb;
  v_total_days int := 0; v_sum_precise numeric := 0; v_amount numeric; v_notes text;
begin
  -- Guards (verbatim order from source)
  if p_activation_mode = 'existing_resident_import' then
    return jsonb_build_object('has_catchup', false, 'reason', 'existing_resident_import'); end if;
  if p_move_in_proration_allowed is false then
    return jsonb_build_object('has_catchup', false, 'reason', 'move_in_proration_allowed=false on alias'); end if;
  if p_start_date is null then
    return jsonb_build_object('has_catchup', false, 'reason', 'no start_date'); end if;
  -- A start_date after today is billed from the start date (owner decision
  -- 2026-10-31): there is no future-start refusal.
  if p_next_invoice_date is null then
    return jsonb_build_object('has_catchup', false, 'reason', 'no next_invoice_date'); end if;
  if p_has_prior_catchup then
    return jsonb_build_object('has_catchup', false, 'reason', 'prior admission catch-up exists'); end if;

  -- Advance stale next_invoice_date forward until strictly after today.
  -- (A future start has next_invoice_date >= start_date > today: no advance.)
  v_eff := p_next_invoice_date;
  while v_eff <= v_today and v_safety < 24 loop
    v_eff := advance_anchor(v_eff, v_freq);
    v_safety := v_safety + 1;
  end loop;
  if v_safety >= 24 then
    return jsonb_build_object('has_catchup', false, 'reason', 'next_invoice_date advance loop exceeded safety bound'); end if;

  -- Catch-up ends the day before the next standard period starts.
  v_next_period_start := billing_period_start(v_eff, v_freq, v_is_reverse);
  v_catchup_end := v_next_period_start - 1;
  if v_catchup_end < p_start_date then
    return jsonb_build_object('has_catchup', false, 'reason', 'catch-up window is empty (next_period_start <= start_date)'); end if;

  -- Monthly-equivalent rate (daily alias synthesizes ×30, legacy path).
  v_monthly_rate := case when p_rate_type = 'monthly'
                         then coalesce(p_rate_amount, 0)
                         else coalesce(p_rate_amount, 0) * 30 end;

  -- Walk month-boundary segments; each uses its own month's day count.
  v_cursor := p_start_date;
  while v_cursor <= v_catchup_end loop
    v_seg_year  := extract(year from v_cursor)::int;
    v_seg_month := extract(month from v_cursor)::int;
    v_seg_month_last := extract(day from (make_date(v_seg_year, v_seg_month, 1) + interval '1 month - 1 day'))::int;
    v_seg_month_end  := make_date(v_seg_year, v_seg_month, v_seg_month_last);
    v_seg_end   := least(v_seg_month_end, v_catchup_end);
    v_seg_days  := (v_seg_end - v_cursor) + 1;
    v_seg_amount := (v_seg_days::numeric * v_monthly_rate) / v_seg_month_last;  -- FULL PRECISION
    v_segments := v_segments || jsonb_build_object(
      'start', to_char(v_cursor,'YYYY-MM-DD'), 'end', to_char(v_seg_end,'YYYY-MM-DD'),
      'days', v_seg_days, 'days_in_month', v_seg_month_last,
      'monthly_rate', v_monthly_rate, 'seg_amount', v_seg_amount);
    v_total_days  := v_total_days + v_seg_days;
    v_sum_precise := v_sum_precise + v_seg_amount;
    v_cursor := v_seg_end + 1;
  end loop;

  v_amount := round(v_sum_precise, 2);  -- ROUND ONCE at the end
  v_notes := 'Prorated admission invoice — ' || coalesce(p_alias_name,'Payer')
             || ' | ' || to_char(p_start_date,'YYYY-MM-DD') || ' to ' || to_char(v_catchup_end,'YYYY-MM-DD')
             || ' | ' || v_total_days || 'd';

  return jsonb_build_object(
    'has_catchup', true,
    'period_start', to_char(p_start_date,'YYYY-MM-DD'),
    'period_end', to_char(v_catchup_end,'YYYY-MM-DD'),
    'days', v_total_days, 'amount', v_amount, 'segments', v_segments,
    'notes', v_notes, 'invoice_type', 'prorated_admission',
    'next_invoice_date', to_char(v_eff,'YYYY-MM-DD'));
end; $function$;

CREATE OR REPLACE FUNCTION public.generate_admission_catchup_for_profile(p_profile_id uuid, p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_catch jsonb; v_ps date; v_pe date; v_days int; v_amount numeric; v_new_nid date;
  v_fac_id uuid; v_fac_name text; v_llc text; v_disp text;
  v_terms int; v_due date; v_email text; v_delivery_status text; v_sched timestamptz;
  v_number text; v_inv_id uuid;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;

  -- Bed-lease safety net: for a bed-lease resident, SSC never bills the
  -- private-pay portion — no catch-up stub either.
  if res.placement_type = 'bed_lease' and prof.billing_type = 'private_pay' then
    return jsonb_build_object('created', false,
      'reason', 'bed-lease resident: private-pay portion is collected by the facility, not SSC');
  end if;

  if coalesce(prof.billing_active, true) = false then
    return jsonb_build_object('created', false, 'reason', 'billing_active=false (imported, not yet live)'); end if;
  if prof.start_date is null then return jsonb_build_object('created', false, 'reason', 'no start_date'); end if;
  -- A start_date after the run date is billed from the start date (owner
  -- decision 2026-10-31): there is no future-start refusal.

  -- Only calendar_based payers get a prorated stub.
  if al.billing_type <> 'calendar_based' then
    return jsonb_build_object('created', false, 'reason', 'usage_based admission billed by recurring run segments — no stub'); end if;

  -- Idempotency: any non-void invoice on this profile means the stub is already handled.
  if exists (select 1 from accounting_invoice where billing_profile_id = p_profile_id and status <> 'void') then
    return jsonb_build_object('created', false, 'reason', 'invoices already exist for this profile'); end if;

  v_catch := compute_admission_catchup(
    prof.start_date, prof.next_invoice_date, prof.rate_type, prof.rate_amount,
    coalesce(prof.recurring_frequency, 'monthly'), al.billing_period_direction,
    prof.activation_mode, al.move_in_proration_allowed, false, v_run, al.alias);

  if not coalesce((v_catch->>'has_catchup')::boolean, false) then
    return jsonb_build_object('created', false, 'reason', v_catch->>'reason'); end if;

  v_ps := (v_catch->>'period_start')::date; v_pe := (v_catch->>'period_end')::date;
  v_days := (v_catch->>'days')::int; v_amount := (v_catch->>'amount')::numeric;
  v_new_nid := (v_catch->>'next_invoice_date')::date;

  -- Facility: move-in facility (resident.assigned_facility_id), fallback to assignment on start_date.
  select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc from facility f where f.id = res.assigned_facility_id;
  if v_fac_id is null then
    select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id and a.start_date <= prof.start_date and (a.end_date is null or a.end_date >= prof.start_date)
    order by a.start_date desc limit 1;
  end if;
  if v_fac_id is null then return jsonb_build_object('created', false, 'reason', 'cannot resolve facility'); end if;

  v_terms := coalesce(al.payment_terms_days,
    case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
         when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
  v_due := v_run + v_terms;

  v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, res.responsible_party_email, ''), '');
  if al.requires_manual_portal_upload or al.manual_only then v_delivery_status := 'portal_required'; v_email := null; v_sched := null;
  elsif v_email is not null then v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
  else v_delivery_status := 'manual_delivery_required'; v_sched := null; end if;

  v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
  insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
    number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
    status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
  values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
    v_number, v_run, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
    'open', 'prorated_admission', v_delivery_status, v_email, v_sched,
    format('Prorated admission invoice — %s | %s to %s | %sd', al.alias, v_ps, v_pe, v_days),
    now()) returning id into v_inv_id;

  v_disp := regexp_replace(coalesce(v_fac_name, ''), '^#\d+\s*', '');
  insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
  values (v_inv_id, prof.resident_id, format('%s–%s | %s | Prorated admission (%sd)', v_ps, v_pe, v_disp, v_days),
    'room_and_board', v_days, round(case when prof.rate_type='monthly' then prof.rate_amount/30 else prof.rate_amount end, 2),
    v_amount, v_ps, v_pe);

  -- Converge next_invoice_date so the first FULL period bills normally afterward.
  update billing_profile set next_invoice_date = v_new_nid where id = p_profile_id;

  return jsonb_build_object('created', true, 'invoice_type', 'prorated_admission', 'invoice_number', v_number,
    'amount', v_amount, 'days', v_days, 'period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'),
    'due_date', to_char(v_due,'YYYY-MM-DD'), 'facility', v_fac_name, 'llc_id', v_llc,
    'delivery_status', v_delivery_status, 'next_invoice_date', to_char(v_new_nid,'YYYY-MM-DD'));
end; $function$;

CREATE OR REPLACE FUNCTION public.activate_resident(p_resident_id uuid, p_payer_alias_id uuid, p_activation_mode text DEFAULT 'new_move_in'::text, p_billing_start_date date DEFAULT NULL::date, p_rate_amount numeric DEFAULT NULL::numeric, p_pay_terms text DEFAULT NULL::text, p_authorization_start_date date DEFAULT NULL::date, p_authorization_exp_date date DEFAULT NULL::date, p_billing_contact_name text DEFAULT NULL::text, p_billing_contact_email text DEFAULT NULL::text, p_billing_contact_phone text DEFAULT NULL::text, p_payer_email text DEFAULT NULL::text, p_rp_name text DEFAULT NULL::text, p_rp_phone text DEFAULT NULL::text, p_rp_email text DEFAULT NULL::text, p_medi_cal_cin text DEFAULT NULL::text, p_secondary_type text DEFAULT NULL::text, p_secondary_amount numeric DEFAULT NULL::numeric, p_secondary_billing_start date DEFAULT NULL::date, p_run_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run        date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  al           payer_alias%rowtype;
  res          resident%rowtype;
  v_move_in    date;
  v_mode       text := case when p_activation_mode = 'existing_resident_import'
                            then 'existing_resident_import' else 'new_move_in' end;
  v_import     boolean := (v_mode = 'existing_resident_import');
  v_bstart     date;
  v_is_recup   boolean; v_is_lt boolean; v_is_charity boolean; v_is_loa boolean; v_is_kaiser boolean;
  v_rate_type  text; v_rate numeric; v_pay_terms text; v_freq text; v_recurring boolean;
  v_nid        date; v_btype text; v_catch_path text;
  v_primary_id uuid; v_catch jsonb;
  v_sec_type   text; v_sec_alias payer_alias%rowtype;
  v_sec_start  date; v_sec_nid date; v_sec_id uuid; v_sec_plan jsonb := null; v_sec_catch jsonb := null;
  v_party      jsonb;
  v_res_name   text;
  v_audit_res  jsonb; v_audit_payer text; v_audit_role text; v_audit_pid uuid;
begin
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('ok',false,'error','resident not found'); end if;

  select * into al from payer_alias where id = p_payer_alias_id;
  if not found then return jsonb_build_object('ok',false,'error','payer_alias not found'); end if;

  select a.start_date into v_move_in
  from assignment a
  where a.resident_id = p_resident_id and a.status = 'active'
  order by a.start_date desc limit 1;
  if v_move_in is null then
    return jsonb_build_object('ok',false,'error','no active assignment — resident is not placed in a bed');
  end if;

  v_is_recup   := al.canonical = 'mastercare_recuperative';
  v_is_lt      := al.canonical = 'mastercare_long_term';
  v_is_charity := al.canonical = 'charity_subsidy';
  v_is_loa     := al.max_invoices is not null;
  v_is_kaiser  := al.canonical = 'kaiser';

  if v_is_lt and coalesce(p_secondary_type,'charity') = 'private_pay'
     and coalesce(p_secondary_amount,0) <= 0 then
    return jsonb_build_object('ok',false,'error','MC Long-Term private_pay secondary requires p_secondary_amount > 0');
  end if;

  v_bstart := case when v_import then coalesce(p_billing_start_date, v_move_in) else v_move_in end;

  v_rate := coalesce(p_rate_amount, al.default_rate,
                     case when v_is_recup then 202.70 when v_is_charity then 0 else null end);
  if v_rate is null then
    return jsonb_build_object('ok',false,'error','rate_amount required (no default on alias)');
  end if;
  if v_rate <= 0 and not v_is_charity then
    return jsonb_build_object('ok',false,'error','rate_amount must be > 0 for a billable payer');
  end if;

  v_rate_type := case when v_is_recup then 'daily' else 'monthly' end;
  v_pay_terms := coalesce(p_pay_terms,
                          case when coalesce(al.payment_terms_days,30)=0 then 'due_on_receipt'
                               else 'net_'||coalesce(al.payment_terms_days,30)::text end);
  v_freq      := case when al.invoice_schedule = '15th_and_last' then 'semi_monthly' else 'monthly' end;
  v_recurring := coalesce(al.automation_enabled, false);

  v_btype := case al.canonical
               when 'mastercare_recuperative' then 'recuperative'
               when 'mastercare_long_term'    then 'long_term'
               when 'asc' then 'long_term' when 'alta' then 'long_term'
               when 'calaim' then 'long_term' when 'ils' then 'long_term'
               when 'kaiser' then 'other' when 'sutter' then 'other'
               when 'charity_subsidy' then 'supplemental'
               else 'private_pay' end;

  v_nid := compute_next_invoice_date_from_start(v_bstart, al.invoice_schedule, al.billing_period_days);
  if v_import and al.invoice_schedule = '20th_of_month' then
    v_nid := (date_trunc('month', v_bstart)::date - interval '1 month')::date + 19;
  end if;

  v_catch_path := case
    when v_is_charity then 'none (charity $0)'
    when v_is_loa and v_is_kaiser and not v_import then 'loa_invoice_1'
    when v_is_loa then 'none (manual LOA later)'
    when al.billing_type = 'calendar_based' then 'admission_catchup_stub'
    else 'none (first period via recurring run)' end;

  v_party := jsonb_strip_nulls(jsonb_build_object(
    'responsible_party_name', p_rp_name, 'responsible_party_phone', p_rp_phone,
    'responsible_party_email', p_rp_email, 'medi_cal_cin', p_medi_cal_cin));

  if v_is_lt then
    v_sec_type := coalesce(p_secondary_type, 'charity');
    if v_sec_type = 'private_pay' then
      select * into v_sec_alias from payer_alias where canonical='private_pay' and active limit 1;
      v_sec_start := case when v_import and p_secondary_billing_start is not null
                          then p_secondary_billing_start else v_bstart end;
      v_sec_nid := compute_next_invoice_date_from_start(v_sec_start, v_sec_alias.invoice_schedule, v_sec_alias.billing_period_days);
      if v_import and v_sec_alias.invoice_schedule = '20th_of_month' then
        v_sec_nid := (date_trunc('month', v_sec_start)::date - interval '1 month')::date + 19;
      end if;
      v_sec_plan := jsonb_build_object('type','private_pay','payer',v_sec_alias.alias,'rate',p_secondary_amount,
        'start_date',v_sec_start,'next_invoice_date',v_sec_nid,'recurring',true,'catch_up','admission_catchup_stub');
    else
      select * into v_sec_alias from payer_alias where canonical='charity_subsidy' and active limit 1;
      v_sec_plan := jsonb_build_object('type','charity','payer',v_sec_alias.alias,'rate',0,
        'start_date',v_bstart,'next_invoice_date',null,'recurring',false,'catch_up','none');
    end if;
  end if;

  -- ── DRY RUN ──────────────────────────────────────────────────────
  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,
      'resident', res.first_name||' '||res.last_name, 'run_date', v_run,
      'resident_party_writes', v_party,
      'primary', jsonb_build_object(
        'payer',al.alias,'canonical',al.canonical,'activation_mode',v_mode,
        'move_in_date',v_move_in,'billing_start_date',v_bstart,'rate_type',v_rate_type,'rate_amount',v_rate,
        'pay_terms',v_pay_terms,'recurring_enabled',v_recurring,'recurring_frequency',v_freq,
        'next_invoice_date',v_nid,'billing_type',v_btype,
        'authorization_required',coalesce(al.authorization_required,false),
        'recoup_start_date', case when v_is_recup then v_move_in else null end,
        'catch_up_action',v_catch_path),
      'secondary', v_sec_plan);
  end if;

  -- ── REAL RUN ─────────────────────────────────────────────────────
  if exists (select 1 from billing_profile
             where resident_id=p_resident_id and payer_alias_id=p_payer_alias_id and status='active') then
    return jsonb_build_object('ok',false,'error','an active profile already exists for this resident + payer');
  end if;

  -- Persist responsible party + CIN BEFORE the profile insert, so the catch-up's
  -- responsible_party_email fallback resolves on the first invoice. coalesce
  -- keeps existing values when a param is null (never wipes).
  if v_party <> '{}'::jsonb then
    update resident set
      responsible_party_name  = coalesce(p_rp_name, responsible_party_name),
      responsible_party_phone = coalesce(p_rp_phone, responsible_party_phone),
      responsible_party_email = coalesce(p_rp_email, responsible_party_email),
      medi_cal_cin            = coalesce(p_medi_cal_cin, medi_cal_cin)
    where id = p_resident_id;
  end if;

  insert into billing_profile (
    resident_id, payer_alias_id, payer_name, payer_type, payer_email, billing_type,
    billing_contact_name, billing_contact_email, billing_contact_phone,
    rate_type, rate_amount, pay_terms, start_date, status, billing_active,
    recurring_enabled, recurring_frequency, next_invoice_date, activation_mode,
    authorization_required, authorization_start_date, authorization_exp_date,
    recoup_start_date, billing_setup_complete
  ) values (
    p_resident_id, p_payer_alias_id, al.alias, al.canonical, p_payer_email, v_btype,
    coalesce(p_billing_contact_name, al.alias), p_billing_contact_email, p_billing_contact_phone,
    v_rate_type, v_rate, v_pay_terms, v_bstart, 'active', true,
    v_recurring, v_freq, v_nid, v_mode,
    coalesce(al.authorization_required,false), p_authorization_start_date, p_authorization_exp_date,
    case when v_is_recup then v_move_in else null end, true
  ) returning id into v_primary_id;

  if v_catch_path = 'loa_invoice_1' then
    perform generate_loa_invoice(v_primary_id, 1, v_run);
    v_catch := jsonb_build_object('action','loa_invoice_1','status','requested');
  elsif v_catch_path = 'admission_catchup_stub' then
    v_catch := generate_admission_catchup_for_profile(v_primary_id, v_run);
  else
    v_catch := jsonb_build_object('action',v_catch_path,'status','no_invoice');
  end if;

  if v_is_lt then
    if v_sec_type = 'private_pay' then
      insert into billing_profile (
        resident_id, payer_alias_id, payer_name, payer_type, billing_type, billing_contact_name,
        rate_type, rate_amount, pay_terms, start_date, status, billing_active,
        recurring_enabled, recurring_frequency, next_invoice_date, activation_mode, billing_setup_complete
      ) values (
        p_resident_id, v_sec_alias.id, 'Private Pay (Resident''s Portion)', v_sec_alias.canonical, 'private_pay',
        coalesce(p_billing_contact_name,'Resident'), 'monthly', p_secondary_amount,
        case when coalesce(v_sec_alias.payment_terms_days,30)=0 then 'due_on_receipt'
             else 'net_'||coalesce(v_sec_alias.payment_terms_days,30)::text end,
        v_sec_start, 'active', true, coalesce(v_sec_alias.automation_enabled,true), 'monthly',
        v_sec_nid, v_mode, true
      ) returning id into v_sec_id;
      v_sec_catch := generate_admission_catchup_for_profile(v_sec_id, v_run);
    else
      insert into billing_profile (
        resident_id, payer_alias_id, payer_name, payer_type, billing_type, billing_contact_name,
        rate_type, rate_amount, pay_terms, start_date, status, billing_active,
        recurring_enabled, recurring_frequency, next_invoice_date, activation_mode, billing_setup_complete
      ) values (
        p_resident_id, v_sec_alias.id, v_sec_alias.alias, v_sec_alias.canonical, 'supplemental',
        coalesce(p_billing_contact_name,'Resident'), 'monthly', 0,
        case when coalesce(v_sec_alias.payment_terms_days,30)=0 then 'due_on_receipt'
             else 'net_'||coalesce(v_sec_alias.payment_terms_days,30)::text end,
        v_bstart, 'active', true, coalesce(v_sec_alias.automation_enabled,false), 'monthly',
        null, v_mode, true
      ) returning id into v_sec_id;
      v_sec_catch := jsonb_build_object('action','none','status','charity_no_invoice');
    end if;
  end if;

  -- ── AUDIT: one billing_audit_log row per catch-up attempt ─────────
  -- Primary, and secondary when one was created. field_changes holds the
  -- full result (created / reason / invoice number / amount / period); the
  -- note says in plain words whether an invoice was made, and if not, why.
  v_res_name := coalesce(nullif(trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')), ''),
                         'resident ' || p_resident_id::text);
  for i in 1..2 loop
    if i = 1 then
      v_audit_role := 'primary'; v_audit_pid := v_primary_id; v_audit_res := v_catch; v_audit_payer := al.alias;
    else
      exit when v_sec_id is null;
      v_audit_role := 'secondary'; v_audit_pid := v_sec_id; v_audit_res := v_sec_catch;
      v_audit_payer := case when v_sec_type = 'private_pay' then 'Private Pay (Resident''s Portion)' else v_sec_alias.alias end;
    end if;
    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes,
      performed_by, performed_by_id, performed_by_email, performed_at, notes)
    values (p_resident_id::text, 'billing_profile', v_audit_pid::text, 'admission_catchup',
      (jsonb_build_object('profile_role', v_audit_role, 'payer', v_audit_payer, 'run_date', to_char(v_run,'YYYY-MM-DD'))
        || coalesce(v_audit_res, '{}'::jsonb))::text,
      'system:activate-resident', auth.uid(), nullif(auth.jwt()->>'email', ''), now(),
      case
        when coalesce((v_audit_res->>'created')::boolean, false) then
          format('Admission catch-up invoice %s created for %s (%s, %s): %s to %s, %s days, $%s. Next regular invoice date %s.',
            v_audit_res->>'invoice_number', v_res_name, v_audit_payer, v_audit_role,
            v_audit_res->>'period_start', v_audit_res->>'period_end', v_audit_res->>'days',
            to_char((v_audit_res->>'amount')::numeric, 'FM999999990.00'), v_audit_res->>'next_invoice_date')
        when v_audit_res ? 'created' then
          format('No admission catch-up invoice for %s (%s, %s): %s.',
            v_res_name, v_audit_payer, v_audit_role, coalesce(v_audit_res->>'reason', 'no reason given'))
        else
          format('No admission catch-up invoice for %s (%s, %s): %s (%s).',
            v_res_name, v_audit_payer, v_audit_role,
            coalesce(v_audit_res->>'action', 'none'), coalesce(v_audit_res->>'status', 'no status'))
      end);
  end loop;

  return jsonb_build_object('ok',true,'dry_run',false,
    'primary_profile_id', v_primary_id, 'next_invoice_date', v_nid,
    'resident_party_writes', v_party,
    'primary_catch_up', v_catch, 'secondary_profile_id', v_sec_id, 'secondary_catch_up', v_sec_catch);
end;
$function$;
