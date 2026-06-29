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

  return jsonb_build_object('ok',true,'dry_run',false,
    'primary_profile_id', v_primary_id, 'next_invoice_date', v_nid,
    'resident_party_writes', v_party,
    'primary_catch_up', v_catch, 'secondary_profile_id', v_sec_id, 'secondary_catch_up', v_sec_catch);
end;
$function$
