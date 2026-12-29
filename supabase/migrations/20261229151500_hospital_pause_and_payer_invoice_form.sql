-- Hospital pause for daily-rate program payers, and the payer's own invoice form (owner decision 2026-12-29).
--
-- 1. 'hospitalization_only' (an existing hold rule that NO payer used when this was written) now means:
--      * whole calendar days (Pacific) away at a hospital, ER or skilled nursing facility are $0;
--      * the day the resident left and the day they came back are billed;
--      * still out: unpaid from the day after they left through the end of the period, discharge day included;
--      * other reasons for being out (signed out, AWOL, other) do not pause billing.
--    One definition, public.hospital_unpaid_days(), is read by the monthly bill, the transfer final bill, the
--    discharge final bill and the payer form, so they cannot disagree.
--    The MasterCare rules (recuperative_rules, long_term_rules) are not changed. Bodies below are the live ones read
--    2026-12-29 (md5-checked before replacing) plus only the lines about the hospital pause.
-- 2. payer_alias.invoice_form_template / invoice_cc_emails: a payer that wants its own form gets it filled and
--    attached to the invoice email by send-invoices, copied to the payer's other contacts.
-- 3. public.payer_invoice_form_data(invoice): the facts for that form, service_role only. It refuses (ok = false with a
--    plain reason) rather than hand back a form that does not add up to the invoice.
-- 4. New payer "A Voice for Seniors" and its accounting customer. No billing profile and no invoice is created here,
--    so nothing is billed until a person adds a profile that uses it.
-- 5. A hospital date entered or changed after the bill was made raises one accounting alert with both amounts.
--
-- Rollback: supabase/rollbacks/20261229151500_rollback_hospital_pause_and_payer_invoice_form.sql

-- ---------- 0. the live bodies are the ones this file was built from ----------
do $guard$
declare r record;
begin
  for r in
    select e.f, e.live, md5(replace(p.prosrc, chr(13), '')) as now_md5, position('hospital_unpaid_days' in p.prosrc) > 0
             or position('hold_status' in p.prosrc) > 0 or position('''long_term_rules'',''hospitalization_only''' in p.prosrc) > 0 as ours
      from (values
        ('public.apply_hold_adjustment(date,date,integer,jsonb,text,numeric)', 'daf9868062c3b950f66121d4080ae755'),
        ('public.apply_transfer_hold_adjustment(date,date,jsonb,text,numeric)', 'fdc7161ec2f87cdb432e2f936d596ac5'),
        ('public.generate_transfer_final_invoice(uuid,uuid,date,date)', '0d7750f0ebcd777ba2a00377c082b042'),
        ('public.generate_discharge_final_invoice(uuid,date,date,text,date,date)', '9e3078fcf3ebbabf9a708ed969b670bb')) e(f, live)
      left join pg_proc p on p.oid = to_regprocedure(e.f)
  loop
    if r.now_md5 is null then raise exception 'missing function %', r.f; end if;
    if r.now_md5 <> r.live and not r.ours then
      raise exception '% changed since this migration was written; rebuild it from the live body first', r.f;
    end if;
  end loop;
  if exists (select 1 from public.payer_alias where hold_adjustment_type = 'hospitalization_only' and canonical <> 'a_voice_for_seniors') then
    raise exception 'a payer already uses hospitalization_only; its bills would change. Review before applying';
  end if;
end $guard$;

-- ---------- 1. the shared hospital day rule ----------
create or replace function public.hospital_stays(p_holds jsonb)
returns table (out_date date, back_date date, came_back boolean)
language sql stable
set search_path = public, pg_temp
as $function$
  -- Hospital / ER / SNF holds as merged stays. out_date = the day they left; back_date = first day back
  -- ('infinity' while still out). Times with an offset are turned into Pacific; times without one already are.
  with h as (
    select e->>'hold_status' as st,
           case when e->>'hold_start' ~ ':\d\d(\.\d+)?([+-]\d\d(:?\d\d)?|Z)$'
                then (e->>'hold_start')::timestamptz at time zone 'America/Los_Angeles' else (e->>'hold_start')::timestamp end as s,
           case when e->>'hold_end' is null then 'infinity'::timestamp
                when e->>'hold_end' ~ ':\d\d(\.\d+)?([+-]\d\d(:?\d\d)?|Z)$'
                then (e->>'hold_end')::timestamptz at time zone 'America/Los_Angeles' else (e->>'hold_end')::timestamp end as t
      from jsonb_array_elements(coalesce(p_holds, '[]'::jsonb)) e
     where e->>'hold_reason' in ('emergency_room', 'admitted_hospital', 'discharged_snf')
  ), fixed as (
    -- 'closed' = ended by a discharge while still out: they never came back, so the last day is unpaid too
    select s, case when st = 'closed' and t <> 'infinity' then (t::date + 1)::timestamp else t end as t,
           coalesce(st, '') = 'closed' as closed
      from h where s is not null
  ), merged as (
    select unnest(range_agg(tsrange(s, t, '[)'))) as r from fixed where t > s
  )
  select lower(r)::date, coalesce(upper(r), 'infinity')::date,
         coalesce(upper(r), 'infinity') <> 'infinity'
           and not exists (select 1 from fixed f where f.closed and f.t = upper(r))
    from merged;
$function$;

create or replace function public.hospital_unpaid_days(p_start date, p_end date, p_holds jsonb)
returns setof date
language sql stable
set search_path = public, pg_temp
as $function$
  select d::date
    from generate_series(p_start::timestamp, p_end::timestamp, interval '1 day') d
   where exists (select 1 from public.hospital_stays(p_holds) s where d::date > s.out_date and d::date < s.back_date)
   order by 1;
$function$;

create or replace function public.resident_hold_days_json(p_resident_id uuid)
returns jsonb
language sql stable
set search_path = public, pg_temp
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'hold_start', to_char(h.hold_start at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS'),
           'hold_end', to_char(h.hold_end at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS'),
           'hold_reason', h.hold_reason, 'hold_status', h.status) order by h.hold_start), '[]'::jsonb)
    from public.resident_hold_event h
   where h.resident_id = p_resident_id and h.status in ('active', 'returned', 'closed');
$function$;

revoke all on function public.hospital_stays(jsonb) from public, anon;
revoke all on function public.hospital_unpaid_days(date, date, jsonb) from public, anon;
revoke all on function public.resident_hold_days_json(uuid) from public, anon;
-- signed-in users run transfers and discharges themselves (those functions are SECURITY INVOKER)
grant execute on function public.hospital_stays(jsonb) to authenticated, service_role;
grant execute on function public.hospital_unpaid_days(date, date, jsonb) to authenticated, service_role;
grant execute on function public.resident_hold_days_json(uuid) to authenticated, service_role;

-- ---------- 2. monthly bill: the hold engine ----------
CREATE OR REPLACE FUNCTION public.apply_hold_adjustment(p_period_start date, p_period_end date, p_days integer, p_hold_events jsonb, p_hold_adjustment_type text, p_daily_rate numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_base numeric := round(p_daily_rate * p_days, 2);
  v_segS date := p_period_start;
  v_segE date := p_period_end + 1;                 -- exclusive boundary (date)
  v_segS_ms double precision := extract(epoch from v_segS::timestamp) * 1000;
  v_segE_ms double precision := extract(epoch from v_segE::timestamp) * 1000;
  v_day_ms double precision := 86400000;
  h jsonb;
  v_overlap jsonb := '[]'::jsonb;
  v_hs_ms double precision; v_he_ms double precision;
  v_billable int; v_hS date; v_hE date; v_hds date; v_hde date; v_mid int;
  v_base_ms double precision := p_days::double precision * 86400000;   -- FIX: double, no int overflow
  v_adj_ms double precision; v_cs double precision; v_ce double precision;
  v_t1 double precision; v_t2 double precision;
  v_adj_days numeric; v_amt numeric; v_was boolean;
begin
  if p_hold_adjustment_type is null or p_hold_adjustment_type = 'none' then
    return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false, 'notes', null);
  end if;

  -- Hospital pause (hospital_pause migration): whole calendar days away at a hospital / ER / SNF are $0; the day
  -- the resident left and the day they came back are billed. One shared day list: hospital_unpaid_days().
  if p_hold_adjustment_type = 'hospitalization_only' then
    select count(*)::int into v_mid from public.hospital_unpaid_days(p_period_start, p_period_end, p_hold_events);
    v_billable := greatest(0, p_days - v_mid);
    v_amt := round(p_daily_rate * v_billable, 2);
    return jsonb_build_object('adjusted_amount', v_amt, 'adjusted_days', v_billable, 'was_adjusted', v_mid > 0,
      'notes', case when v_mid > 0 then format('Hospital pause: %s full day(s) away not billed; the day out and the day back are billed.', v_mid) else null end);
  end if;

  for h in select * from jsonb_array_elements(coalesce(p_hold_events, '[]'::jsonb)) loop
    v_hs_ms := extract(epoch from (h->>'hold_start')::timestamp) * 1000;
    v_he_ms := case when h->>'hold_end' is not null
                    then extract(epoch from (h->>'hold_end')::timestamp) * 1000
                    else extract(epoch from now()) * 1000 end;
    if v_hs_ms < v_segE_ms and v_he_ms > v_segS_ms then
      v_overlap := v_overlap || h;
    end if;
  end loop;

  if jsonb_array_length(v_overlap) = 0 then
    return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false, 'notes', null);
  end if;

  if p_hold_adjustment_type = 'recuperative_rules' then
    v_billable := p_days;
    for h in select * from jsonb_array_elements(v_overlap) loop
      v_hS := left(h->>'hold_start', 10)::date;
      v_hE := case when h->>'hold_end' is not null then left(h->>'hold_end', 10)::date else null end;
      v_hds := greatest(v_hS, v_segS);
      v_hde := case when v_hE is not null then least(v_hE, v_segE) else v_segE end;
      if v_hds <= v_hde then
        if (v_hds + 1) <= v_hde then
          v_mid := (v_hde - v_hds) - 1;
          v_billable := v_billable - greatest(0, v_mid);
        end if;
      end if;
    end loop;
    v_adj_days := greatest(0, v_billable);
    v_amt := round(p_daily_rate * v_adj_days, 2);
    v_was := abs(v_amt - v_base) > 0.01;
    return jsonb_build_object('adjusted_amount', v_amt, 'adjusted_days', v_adj_days, 'was_adjusted', v_was,
      'notes', case when v_was then 'Recuperative rules: first and return days billed, middle days $0.' else null end);
  end if;

  if p_hold_adjustment_type = 'long_term_rules' then
    v_adj_ms := v_base_ms;
    for h in select * from jsonb_array_elements(v_overlap) loop
      v_hs_ms := extract(epoch from (h->>'hold_start')::timestamp) * 1000;
      v_he_ms := case when h->>'hold_end' is not null
                      then extract(epoch from (h->>'hold_end')::timestamp) * 1000
                      else extract(epoch from now()) * 1000 end;
      v_cs := greatest(v_hs_ms, v_segS_ms);
      v_ce := least(v_he_ms, v_segE_ms);
      v_t1 := v_hs_ms + 15 * v_day_ms;
      v_t2 := v_hs_ms + 31 * v_day_ms;
      v_adj_ms := v_adj_ms - greatest(0, least(v_t2, v_ce) - greatest(v_t1, v_cs)) * 0.5;
      v_adj_ms := v_adj_ms - greatest(0, v_ce - greatest(v_t2, v_cs));
    end loop;
    v_adj_days := round((greatest(0, v_adj_ms / v_day_ms))::numeric, 2);
    v_amt := round(p_daily_rate * v_adj_days, 2);
    v_was := abs(v_amt - v_base) > 0.01;
    return jsonb_build_object('adjusted_amount', v_amt, 'adjusted_days', v_adj_days, 'was_adjusted', v_was,
      'notes', case when v_was then 'Long-term rules: 100% d0-15, 50% d15-31, $0 after d31.' else null end);
  end if;

  if p_hold_adjustment_type = 'manual_override' then
    return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false,
      'notes', 'Manual override: hold event present — review required.');
  end if;

  return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false, 'notes', null);
end; $function$;

-- ---------- 3. transfer final bill ----------
CREATE OR REPLACE FUNCTION public.apply_transfer_hold_adjustment(p_period_start date, p_period_end date, p_holds jsonb, p_pause_type text, p_daily numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_total int := (p_period_end - p_period_start) + 1;
  v_res jsonb;
begin
  if p_pause_type not in ('recuperative_rules','long_term_rules','hospitalization_only') then
    return jsonb_build_object('amount', round(p_daily * v_total, 2), 'billable_days', v_total, 'adjusted', false);
  end if;
  -- single canonical hold engine so transfer & recurring can never diverge again
  v_res := apply_hold_adjustment(p_period_start, p_period_end, v_total, p_holds, p_pause_type, p_daily);
  return jsonb_build_object(
    'amount',        round((v_res->>'adjusted_amount')::numeric, 2),
    'billable_days', (v_res->>'adjusted_days')::numeric,
    'adjusted',      (v_res->>'was_adjusted')::boolean
  );
end; $function$;

CREATE OR REPLACE FUNCTION public.generate_transfer_final_invoice(p_resident_id uuid, p_old_facility_id uuid, p_transfer_date date, p_issue_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  res resident%rowtype; v_old_llc text; v_old_name text; v_new_name text; v_new_addr text;
  v_assign_start date; v_last_day date := p_transfer_date - 1;
  prof billing_profile%rowtype; al payer_alias%rowtype;
  v_cycle date; v_ps date; v_pe date; v_dim int; v_daily numeric;
  v_holds jsonb; v_hold jsonb; v_amount numeric; v_bd numeric; v_adj boolean;
  v_terms int; v_due date; v_email text; v_number text; v_inv_id uuid;
  v_gen jsonb := '[]'::jsonb; v_skip jsonb := '[]'::jsonb;
  -- overlap guard (new)
  v_mode text := public.transfer_invoice_delivery_mode();
  v_overlaps int := 0; v_alert_id uuid; v_blockers jsonb; v_blockers_txt text; v_msg text; v_msgs text := '';
  -- lapse pause (20261227064500): a profile paused for an insurance lapse is billed for its unbilled days
  -- at the old home through the last owed day, one invoice per month; every other profile is unchanged.
  v_lapse_cut date; v_last_billed date; v_ps0 date; v_pe0 date; v_next date;
begin
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('error','resident not found'); end if;
  select name, llc_id into v_old_name, v_old_llc from facility where id = p_old_facility_id;
  if v_old_llc is null then return jsonb_build_object('error','old facility not found or has no LLC'); end if;

  select regexp_replace(f.name,'^#\d+\s*',''), f.address into v_new_name, v_new_addr
  from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
  where a.resident_id = p_resident_id and a.status='active' and f.id <> p_old_facility_id
  order by a.start_date desc limit 1;

  select min(a.start_date) into v_assign_start
  from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id
  where a.resident_id = p_resident_id and rm.facility_id = p_old_facility_id;
  if v_assign_start is null then
    return jsonb_build_object('success',true,'message','no prior assignment at old facility','invoices_generated',0); end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'hold_start', to_char(h.hold_start,'YYYY-MM-DD"T"HH24:MI:SSOF'),
    'hold_end', case when h.hold_end is not null then to_char(h.hold_end,'YYYY-MM-DD"T"HH24:MI:SSOF') else null end,
    -- read only by the hospital pause (hospitalization_only); the MasterCare rules ignore these keys
    'hold_reason', h.hold_reason, 'hold_status', h.status)),'[]'::jsonb)
  into v_holds from resident_hold_event h where h.resident_id = p_resident_id;

  for prof in select * from billing_profile where resident_id = p_resident_id and status='active' loop
    select * into al from payer_alias where id = prof.payer_alias_id;
    if not found then v_skip := v_skip || jsonb_build_object('payer_name',prof.payer_name,'reason','no payer alias'); continue; end if;
    if al.billing_type = 'calendar_based' then
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason','calendar_based/prepaid — already billed in advance'); continue; end if;
    if al.billing_type <> 'usage_based' then
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('unsupported billing_type %s',al.billing_type)); continue; end if;

    if al.invoice_schedule in ('15th_and_last','semi_monthly') then
      v_cycle := case when extract(day from p_transfer_date) <= 15 then date_trunc('month',p_transfer_date)::date
                      else (date_trunc('month',p_transfer_date) + interval '15 days')::date end;
    else v_cycle := date_trunc('month',p_transfer_date)::date; end if;

    v_lapse_cut := public.billing_profile_lapse_last_owed_day(prof.id);
    if v_lapse_cut is null then
      v_ps0 := greatest(v_cycle, v_assign_start, coalesce(prof.start_date, date '1900-01-01'));
      v_pe0 := v_last_day;
    else
      select max(period_end) into v_last_billed from accounting_invoice
       where billing_profile_id = prof.id and status <> 'void' and period_end is not null
         and invoice_type is distinct from 'credit_memo' and not coalesce(is_soft_deleted, false);
      -- never reach back before the month billing was paused (older gaps are not this invoice's job)
      v_ps0 := greatest(coalesce(v_last_billed + 1, v_assign_start), v_assign_start, coalesce(prof.start_date, date '1900-01-01'),
                        date_trunc('month', v_lapse_cut)::date);
      v_pe0 := least(v_last_day, v_lapse_cut);
      if v_ps0 > v_pe0 then
        v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',
          format('billing paused for insurance lapse; nothing owed (MasterCare billed through %s)', to_char(v_ps0 - 1,'YYYY-MM-DD')),
          'lapse_owed_through',to_char(v_lapse_cut,'YYYY-MM-DD'));
        continue;
      end if;
    end if;
    if v_ps0 > v_pe0 then v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('invalid period %s > %s',v_ps0,v_pe0)); continue; end if;
    v_next := v_ps0;
    while v_next <= v_pe0 loop
    v_ps := v_next;
    v_pe := least(v_pe0, (date_trunc('month', v_next) + interval '1 month - 1 day')::date);
    v_next := v_pe + 1;
    if exists (select 1 from accounting_invoice where billing_profile_id=prof.id and payer_alias_id=al.id
               and facility_id=p_old_facility_id and period_start=v_ps and period_end=v_pe and status<>'void') then
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('duplicate — invoice exists for %s–%s',v_ps,v_pe)); continue; end if;

    v_dim := extract(day from (date_trunc('month',v_ps)+interval '1 month - 1 day'))::int;
    v_daily := case when prof.rate_type='daily' then prof.rate_amount else prof.rate_amount/v_dim end;
    v_hold := apply_transfer_hold_adjustment(v_ps, v_pe, v_holds, al.hold_adjustment_type, v_daily);
    v_amount := (v_hold->>'amount')::numeric; v_bd := (v_hold->>'billable_days')::numeric; v_adj := (v_hold->>'adjusted')::boolean;

    -- OVERLAP GUARD (new): any other invoice on this profile+payer that shares a day with
    -- this one means the days are already billed. Do not create, void or credit anything.
    if public.invoice_period_overlap(prof.id, al.id, v_ps, v_pe) then
      v_alert_id := public.invoice_overlap_alert_raise(prof.id, p_resident_id, p_old_facility_id, v_old_llc,
                      v_ps, v_pe, v_amount, 'transfer final invoice', al.alias);
      select coalesce(jsonb_agg(jsonb_build_object('invoice_number', o.invoice_number, 'period_start', o.period_start,
               'period_end', o.period_end, 'total', o.total, 'status', o.status) order by o.period_start, o.invoice_number), '[]'::jsonb),
             string_agg(format('%s (%s to %s, $%s)', o.invoice_number, o.period_start, o.period_end,
                               to_char(o.total, 'FM999999990.00')), '; ' order by o.period_start, o.invoice_number)
        into v_blockers, v_blockers_txt
        from public.invoice_period_overlaps(prof.id, al.id, v_ps, v_pe) o;
      v_msg := format('Final invoice NOT created for %s (%s to %s, $%s): those days are already on invoice %s. Nothing was voided or credited. Accounting has been alerted to review.',
                      al.alias, v_ps, v_pe, to_char(v_amount, 'FM999999990.00'), v_blockers_txt);
      v_overlaps := v_overlaps + 1;
      v_msgs := case when v_msgs = '' then v_msg else v_msgs || ' ' || v_msg end;
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',v_msg,'overlap',true,
        'would_be_period_start',to_char(v_ps,'YYYY-MM-DD'),'would_be_period_end',to_char(v_pe,'YYYY-MM-DD'),
        'would_be_amount',v_amount,'blocking_invoices',v_blockers,'alert_id',v_alert_id);
      continue;
    end if;

    v_terms := coalesce(al.payment_terms_days, case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
         when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
    v_due := p_issue_date + v_terms;
    v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''),'');

    v_number := claim_invoice_number(v_old_llc, extract(year from p_issue_date)::int);
    -- DELIVERY SETTING (new, see transfer_invoice_delivery_mode()): 'auto_send' is the unchanged behaviour.
    insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
      number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
      status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
    values (v_old_llc, p_old_facility_id, p_resident_id, prof.id, al.id,
      v_number, p_issue_date, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
      'open','standard', case when v_email is not null and v_mode = 'auto_send' then 'queued' else 'not_sent' end, v_email,
      case when v_email is not null and v_mode = 'auto_send' then now()+interval '15 minutes' else null end,
      format('Final invoice — resident relocated to %s on %s. %s | service %s to %s | %sd%s%s',
             coalesce(v_new_name,'another facility'),
             to_char(p_transfer_date,'MM/DD/YYYY'),
             al.alias, v_ps, v_pe, v_bd,
             case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end,
             case when v_adj then ' (hold-adjusted)' else '' end),
      now()) returning id into v_inv_id;

    insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
    values (v_inv_id, p_resident_id,
      format('%s – %s | %s | relocated to %s on %s | %sd%s',
             v_ps, v_pe, al.alias, coalesce(v_new_name,'another facility'),
             to_char(p_transfer_date,'MM/DD/YYYY'), v_bd,
             case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end),
      'room_and_board', v_bd, round(v_daily,2), v_amount, v_ps, v_pe);

    v_gen := v_gen || jsonb_build_object('invoice_number',v_number,'payer_name',al.alias,
      'period_start',to_char(v_ps,'YYYY-MM-DD'),'period_end',to_char(v_pe,'YYYY-MM-DD'),
      'billable_days',v_bd,'amount',v_amount,'hold_adjusted',v_adj,'llc_id',v_old_llc,
      'relocated_to',v_new_name,'relocated_on',to_char(p_transfer_date,'MM/DD/YYYY'),
      'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'))
      || case when v_lapse_cut is not null then jsonb_build_object('lapse_owed_through',to_char(v_lapse_cut,'YYYY-MM-DD')) else '{}'::jsonb end;
    end loop;
  end loop;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,'old_facility',v_old_name,
    'relocated_to',v_new_name,'old_llc_id',v_old_llc,'transfer_date',to_char(p_transfer_date,'YYYY-MM-DD'),
    'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),
    'invoices_generated',jsonb_array_length(v_gen),'invoices_skipped',jsonb_array_length(v_skip),
    'invoices_overlap_skipped',v_overlaps,'message',case when v_overlaps > 0 then v_msgs else null end,
    'generated',v_gen,'skipped',v_skip);
end; $function$;

-- ---------- 4. discharge final bill (hospital pause only; every other payer as before) ----------
create or replace function public.generate_discharge_final_invoice(
  p_profile_id uuid, p_period_start date, p_period_end date,
  p_discharge_status text default 'discharged', p_run_date date default null, p_discharge_date date default null)
returns jsonb
language plpgsql
as $function$
declare
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_days int; v_dim int; v_daily numeric; v_amount numeric;
  v_fac_id uuid; v_fac_name text; v_llc text;
  v_terms int; v_due date; v_email text; v_number text; v_inv_id uuid;
  v_issue date := coalesce(p_run_date, current_date); v_reason text;
  v_billed int; v_hosp int := 0;  -- hospital pause (hospitalization_only payers only)
begin
  if p_period_start is null or p_period_end is null then return jsonb_build_object('created',false,'reason','period_start and period_end required'); end if;
  if p_period_start > p_period_end then return jsonb_build_object('created',false,'reason','period_start after period_end'); end if;
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created',false,'reason','profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  select * into res from resident where id = prof.resident_id;
  if coalesce(al.manual_only,false) then return jsonb_build_object('created',false,'reason','manual_only payer'); end if;
  if public.invoice_period_overlap(p_profile_id, null, p_period_start, p_period_end) then
    return jsonb_build_object('created',false,'reason','period already invoiced'); end if;

  v_days := (p_period_end - p_period_start) + 1;
  v_dim  := extract(day from (date_trunc('month',p_period_end)+interval '1 month - 1 day'))::int;
  v_daily  := case when prof.rate_type='daily' then prof.rate_amount else prof.rate_amount/v_dim end;
  v_amount := case when prof.rate_type='daily' then round(prof.rate_amount*v_days,2) else round(v_daily*v_days,2) end;
  v_billed := v_days;
  -- Hospital pause: only for payers on 'hospitalization_only'. Every other payer is billed exactly as before.
  if al.hold_adjustment_type = 'hospitalization_only' then
    select count(*)::int into v_hosp from public.hospital_unpaid_days(p_period_start, p_period_end, public.resident_hold_days_json(prof.resident_id));
    v_billed := v_days - v_hosp;
    v_amount := round(v_daily * v_billed, 2);
  end if;

  select f.id,f.name,f.llc_id into v_fac_id,v_fac_name,v_llc from facility f where f.id = res.assigned_facility_id;
  if v_fac_id is null then
    select f.id,f.name,f.llc_id into v_fac_id,v_fac_name,v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id=prof.resident_id and a.start_date<=p_period_end and (a.end_date is null or a.end_date>=p_period_start)
    order by a.start_date desc limit 1; end if;
  if v_llc is null then return jsonb_build_object('created',false,'reason','cannot resolve LLC from facility'); end if;

  v_terms := coalesce(al.payment_terms_days, case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
       when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
  v_due := v_issue + v_terms;
  v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''),'');

  v_reason := case when lower(coalesce(p_discharge_status,'')) like '%deceas%' then 'Resident passed away'
                   else 'Resident discharged from facility' end;
  if p_discharge_date is not null then
    v_reason := v_reason || ' on ' || to_char(p_discharge_date,'MM/DD/YYYY');
  end if;

  v_number := claim_invoice_number(v_llc, extract(year from v_issue)::int);
  insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
    number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
    status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
  values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
    v_number, v_issue, v_due, p_period_start, p_period_end, v_amount, 0, v_amount, v_amount, 0,
    'open','standard','not_sent', v_email, null,
    format('Final invoice — %s. %s | service %s to %s (%s day(s)).', v_reason, prof.payer_name, p_period_start, p_period_end, v_days)
      || case when v_hosp > 0 then format(' %s hospital day(s) not billed.', v_hosp) else '' end,
    now()) returning id into v_inv_id;

  insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
  values (v_inv_id, prof.resident_id,
    format('%s — %s (%s to %s, %s days)', prof.payer_name, v_reason, p_period_start, p_period_end, v_days)
      || case when v_hosp > 0 then format(' - %s hospital day(s) not billed', v_hosp) else '' end,
    'room_and_board', v_billed, round(v_daily,2), v_amount, p_period_start, p_period_end);

  return jsonb_build_object('created',true,'invoice_number',v_number,'amount',v_amount,'days',v_days,'billed_days',v_billed,
    'period_start',to_char(p_period_start,'YYYY-MM-DD'),'period_end',to_char(p_period_end,'YYYY-MM-DD'),
    'issue_date',to_char(v_issue,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'),
    'facility',v_fac_name,'llc_id',v_llc,'payer_name',prof.payer_name,'reason',v_reason);
end; $function$;

-- ---------- 5. payer form settings ----------
alter table public.payer_alias add column if not exists invoice_form_template text;
alter table public.payer_alias add column if not exists invoice_cc_emails text[];
do $c$ begin
  if not exists (select 1 from pg_constraint where conname = 'payer_alias_invoice_form_template_check') then
    alter table public.payer_alias add constraint payer_alias_invoice_form_template_check
      check (invoice_form_template is null or invoice_form_template in ('avfs_invoice'));
  end if;
end $c$;
comment on column public.payer_alias.invoice_form_template is 'The payer''s own invoice form that send-invoices fills and attaches. NULL = none.';
comment on column public.payer_alias.invoice_cc_emails is 'Payer contacts copied when the invoice goes to invoice_email.';

create or replace function public.payer_invoice_form_data(p_invoice_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $function$
declare
  inv accounting_invoice%rowtype; al payer_alias%rowtype; res resident%rowtype; fac facility%rowtype;
  v_n int; v_rate numeric; v_member text; v_holds jsonb; v_lines jsonb; v_stays jsonb;
  v_days int; v_unpaid int; v_total numeric;
begin
  select * into inv from accounting_invoice where id = p_invoice_id;
  if not found then return jsonb_build_object('ok', false, 'template', null, 'error', 'invoice not found'); end if;
  select * into al from payer_alias where id = inv.payer_alias_id;
  if al.invoice_form_template is null then return jsonb_build_object('ok', true, 'template', null); end if;
  if inv.period_start is null or inv.period_end is null then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template, 'error', 'the invoice has no service period'); end if;
  if coalesce(inv.invoice_type, 'standard') <> 'standard' then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template, 'error', 'the payer form only covers standard invoices'); end if;

  select count(*), max(unit_price) into v_n, v_rate from invoice_line_item where invoice_id = inv.id;
  if v_n <> 1 then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template,
      'error', format('the invoice has %s lines; the payer form needs exactly one daily-rate line', v_n)); end if;

  select * into res from resident where id = inv.resident_id;
  select * into fac from facility where id = inv.facility_id;
  select nullif(btrim(ip.policy_number), '') into v_member
    from insurance_policy ip
   where ip.resident_id = inv.resident_id and ip.policy_name ilike 'anthem%' and ip.status in ('active', 'renewed')
     and nullif(btrim(ip.policy_number), '') is not null
   order by (ip.status = 'active') desc, ip.insurance_start_date desc nulls last, ip.created_at desc limit 1;
  v_member := coalesce(v_member, nullif(btrim(res.medi_cal_cin), ''));
  if v_member is null then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template,
      'error', 'no Anthem member ID on file for this resident (Insurance tab)'); end if;
  if fac.id is null or nullif(btrim(fac.address), '') is null or nullif(btrim(fac.phone), '') is null
     or coalesce(nullif(btrim(fac.licensee_name), ''), nullif(btrim(fac.administrator_name), '')) is null then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template,
      'error', 'the home is missing its address, phone or licensee name'); end if;

  if res.status in ('discharged', 'deceased') and res.discharge_date < inv.period_end then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template,
      'error', format('the resident left on %s, before the end of the billed period; correct the invoice first', res.discharge_date)); end if;

  v_holds := public.resident_hold_days_json(inv.resident_id);
  v_days := (inv.period_end - inv.period_start) + 1;
  select count(*)::int into v_unpaid from public.hospital_unpaid_days(inv.period_start, inv.period_end, v_holds);
  v_total := round(v_rate * (v_days - v_unpaid), 2);
  if v_total is distinct from inv.total then
    return jsonb_build_object('ok', false, 'template', al.invoice_form_template,
      'error', format('the form adds up to $%s but the invoice is $%s; check the hospital dates, then correct the invoice',
                      to_char(v_total, 'FM999999990.00'), to_char(inv.total, 'FM999999990.00'))); end if;

  -- one line per unbroken run of billed or hospital days
  with d as (
    select x::date as day, x::date in (select public.hospital_unpaid_days(inv.period_start, inv.period_end, v_holds)) as away
      from generate_series(inv.period_start::timestamp, inv.period_end::timestamp, interval '1 day') x
  ), g as (
    select day, away, day - (row_number() over (partition by away order by day))::int as grp from d
  ), runs as (
    select min(day) as s, max(day) as e, away, count(*)::int as n from g group by away, grp
  )
  select jsonb_agg(jsonb_build_object('start', s, 'end', e, 'days', n, 'hospital', away,
           'rate', case when away then 0 else v_rate end, 'amount', case when away then 0 else round(v_rate * n, 2) end,
           'after_hospital', not away and exists (select 1 from runs p where p.away and p.e = runs.s - 1),
           'before_hospital', not away and exists (select 1 from runs p where p.away and p.s = runs.e + 1)) order by s)
    into v_lines from runs;

  select coalesce(jsonb_agg(jsonb_build_object('out', s.out_date,
           'back', case when s.came_back then s.back_date end) order by s.out_date), '[]'::jsonb)
    into v_stays from public.hospital_stays(v_holds) s
   where s.back_date > s.out_date and s.out_date <= inv.period_end and s.back_date >= inv.period_start;

  return jsonb_build_object('ok', true, 'template', al.invoice_form_template,
    'invoice_number', inv.number, 'invoice_date', inv.date, 'period_start', inv.period_start, 'period_end', inv.period_end,
    'facility_name', btrim(regexp_replace(fac.name, '^#\d+\s*', '')), 'facility_address', fac.address,
    'contact_person', coalesce(nullif(btrim(fac.licensee_name), ''), btrim(fac.administrator_name)), 'contact_phone', fac.phone,
    'member_first_name', res.first_name, 'member_last_name', res.last_name, 'member_id', v_member,
    'lines', v_lines, 'hospital_stays', v_stays, 'hospital_days', v_unpaid, 'billed_days', v_days - v_unpaid, 'total', v_total);
end;
$function$;
revoke all on function public.payer_invoice_form_data(uuid) from public, anon, authenticated;
grant execute on function public.payer_invoice_form_data(uuid) to service_role;

-- ---------- 5b. a hospital date entered or changed after the bill went out ----------
-- The bill is made the morning of the last day of the month, so a stay can start, end or be typed in afterwards. The
-- invoice is never changed here: accounting gets one alert per invoice with both amounts, and it closes itself if the
-- dates agree again. A fault here never stops a hold from saving. The alert carries no resident_id on purpose:
-- discharge_resident() closes every open alert of the resident, and the wrong bill would still be wrong.
create or replace function public.hospital_hold_billed_period_alert()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $function$
declare
  v_res uuid := coalesce(new.resident_id, old.resident_id); r record; v_key text; v_expect numeric; v_unpaid int; v_holds jsonb;
  v_end date; v_name text; v_left date;
begin
  begin
    select btrim(concat_ws(' ', first_name, last_name)), case when status in ('discharged', 'deceased') then discharge_date end
      into v_name, v_left from resident where id = v_res;
    for r in
      select i.id, i.number, i.total, i.period_start, i.period_end, i.facility_id, i.llc_id, a.alias, l.rate
        from accounting_invoice i
        join payer_alias a on a.id = i.payer_alias_id and a.hold_adjustment_type = 'hospitalization_only'
        join billing_profile b on b.id = i.billing_profile_id and b.rate_type = 'daily'
        join lateral (select count(*) as n, max(unit_price) as rate from invoice_line_item where invoice_id = i.id) l on l.n = 1
       where i.resident_id = v_res and i.status is distinct from 'void' and i.is_soft_deleted is not true
         and coalesce(i.invoice_type, 'standard') = 'standard' and i.period_start is not null and i.period_end is not null
    loop
      v_holds := coalesce(v_holds, public.resident_hold_days_json(v_res));
      v_key := 'hospital_days_after_bill:' || r.id;
      v_end := greatest(least(r.period_end, v_left), r.period_start - 1);
      select count(*)::int into v_unpaid from public.hospital_unpaid_days(r.period_start, v_end, v_holds);
      v_expect := round(r.rate * ((v_end - r.period_start) + 1 - v_unpaid), 2);
      if v_expect = r.total then
        update system_alert set resolved_at = now(), resolved_by = 'System', updated_at = now(),
               resolved_notes = 'The hospital dates agree with the invoice again.'
         where context_key = v_key and resolved_at is null;
      else
        insert into system_alert (alert_type, alert_domain, severity, notify_roles, resident_id, facility_id, llc_id,
                                  triggered_by_action, context_key, title, description, action_url,
                                  source_entity_type, source_entity_id, promotable)
        values ('hospital_days_after_bill', 'billing', 'warning', array['accounting_manager'], null, r.facility_id, r.llc_id,
                'hospital_hold_billed_period_alert', v_key,
                format('Hospital dates changed after invoice %s was made (%s)', r.number, coalesce(v_name, 'resident')),
                format('%s was billed $%s for %s to %s. With the hospital dates now on file it should be $%s (%s hospital day(s) not billed). The invoice was not changed. Correct it, send the corrected one, then close this alert.',
                       r.alias, to_char(r.total, 'FM999999990.00'), r.period_start, r.period_end, to_char(v_expect, 'FM999999990.00'), v_unpaid),
                '/residents/' || v_res || '?tab=billing', 'accounting_invoice', r.id::text, false)
        on conflict (context_key) where resolved_at is null
        do update set title = excluded.title, description = excluded.description, updated_at = now();
      end if;
    end loop;
  exception when others then
    raise warning 'hospital_hold_billed_period_alert: %', sqlerrm;
  end;
  return null;
end;
$function$;
revoke all on function public.hospital_hold_billed_period_alert() from public, anon, authenticated;
drop trigger if exists trg_hospital_hold_billed_period_alert on public.resident_hold_event;
create trigger trg_hospital_hold_billed_period_alert
  after insert or delete or update of resident_id, status, hold_reason, hold_start, hold_end on public.resident_hold_event
  for each row execute function public.hospital_hold_billed_period_alert();

-- ---------- 6. the payer ----------
insert into public.payer_alias (id, alias, canonical, category, active, billing_type, prepaid, proration_allowed,
  move_in_proration_allowed, move_out_proration_allowed, hold_adjustment_type, pause_logic_type, invoice_schedule,
  billing_period_direction, billing_calculation_method, manual_only, automation_enabled, rate_type, payment_terms_days,
  authorization_required, requires_secondary_profile, late_fee_enabled, collections_track,
  invoice_email, invoice_cc_emails, invoice_form_template, notes)
select 'c1c9d0de-6f0b-4b52-9d7d-3f1f6a2e5b71', 'A Voice for Seniors', 'a_voice_for_seniors', 'government', true,
  'usage_based', false, true, true, true, 'hospitalization_only', 'hospitalization_only', 'last_day_of_month',
  'reverse', 'daily_rate_by_days', false, true, 'daily', 30, true, true, false, 'program_slow',
  'menchie@avoiceforseniors.org', array['mickeyp@avoiceforseniors.org', 'shawana@avoiceforseniors.org'], 'avfs_invoice',
  'CalAIM wrap company under Anthem (like MasterCare Long-Term). Daily rate, billed on the last day of the month for that month. Hospital / SNF days are not billed; the day out and the day back are. Each invoice goes out with their own invoice form filled in. The resident pays room and board on a separate Private Pay (Resident''s Portion) profile. Approval is ongoing: no authorization end date.'
where not exists (select 1 from public.payer_alias where canonical = 'a_voice_for_seniors' or lower(alias) = 'a voice for seniors');

insert into public.accounting_customer (id, llc_id, name, canonical_key, payer_type, is_active)
select 'c1c9d0de-6f0b-4b52-9d7d-3f1f6a2e5b72', null, 'A Voice for Seniors', 'a_voice_for_seniors', 'insurance', true
where not exists (select 1 from public.accounting_customer where canonical_key = 'a_voice_for_seniors');
