-- Invoice period overlap guard (BUILD 1).
--
-- WHY. Two real double bills (LLC0007-INV-2026-0133/0142 and 0134/0141) were
-- created by generate_transfer_final_invoice, whose duplicate check only looks
-- for an invoice with the EXACT same period_start AND period_end. A monthly run
-- on 11/30 billed 11/1-11/30; a transfer entered the next day billed 11/1-11/29;
-- the dates differ by one day, so the check did not see it. The usage-based path
-- of generate_invoices_for_profile has the same exact-date check.
--
-- WHAT THIS DOES (additive; every function keeps its signature, return type and
-- grants - CREATE OR REPLACE only):
--   1. invoice_period_overlaps(profile, payer_alias, start, end)  - the ONE
--      definition of "overlap": same billing profile, ignoring void, soft-deleted
--      and credit-memo invoices, true when  start <= other_end AND end >= other_start.
--      invoice_period_overlap(...) is the yes/no wrapper over it.
--      p_payer_alias_id NULL = any payer on that profile (the discharge, calendar and
--      admission checks never filtered by payer; the transfer check did).
--   2. generate_transfer_final_invoice: an overlap now SKIPS the invoice (nothing is
--      created, voided or credited), returns a plain message, and raises ONE open
--      billing alert for accounting naming the resident, both invoice numbers,
--      periods and amounts (invoice_overlap_alert_raise, idempotent per profile+period).
--      The old exact-duplicate skip stays first and stays silent (a re-run of the same
--      final invoice is not a new problem).
--   3. generate_invoices_for_profile: calendar path uses the shared predicate (so it now
--      also ignores soft-deleted and credit-memo invoices, which it used to count as
--      "covered"); usage path keeps the exact-match "already covered" skip and now ALSO
--      refuses to create a segment that partially overlaps an invoice (alert, and
--      next_invoice_date is NOT advanced, so nothing is silently dropped).
--   4. generate_discharge_final_invoice and generate_admission_catchup_for_profile use
--      the shared predicate. Behaviour of the discharge skip is unchanged except for the
--      void / soft-deleted / credit-memo rule above.
--   5. transfer_invoice_delivery_mode(): the ONE marked setting for whether a transfer
--      final invoice is emailed automatically. It returns 'auto_send' = today's behaviour
--      (queued, scheduled_send_at = now() + 15 minutes). The open question (auto-send vs
--      hold for review like discharge) is Leadership's. To hold for review, change the one
--      marked line in that function to 'hold_for_review' in a new migration.
--
-- NOT CHANGED: generate_loa_invoice (Kaiser / Sutter; also exact-period check),
-- run_recurring_billing, transfer_resident, claim_invoice_number, any trigger, any cron
-- job, any email path. Manual invoices (screens that insert into accounting_invoice) are
-- not blocked: the guard lives only inside the generators.
--
-- Every function here is SECURITY INVOKER (runs as the caller, like the ones it replaces).
-- system_alert has an authenticated_all policy, so the alert insert needs no definer.
--
-- VERSION: re-check max(version) in supabase_migrations.schema_migrations right before the
-- merge (CLAUDE.md section 0A rule 3). Written against ledger max 20261212191000.

-- ---------------------------------------------------------------------------
-- 1. The shared predicate
-- ---------------------------------------------------------------------------
create or replace function public.invoice_period_overlaps(
  p_profile_id uuid, p_payer_alias_id uuid, p_start date, p_end date)
returns table (invoice_id uuid, invoice_number text, period_start date, period_end date,
               total numeric, status text, invoice_type text)
language sql
stable
set search_path = public, pg_temp
as $$
  select i.id, i.number, i.period_start, i.period_end, i.total, i.status, i.invoice_type
    from public.accounting_invoice i
   where i.billing_profile_id = p_profile_id
     and (p_payer_alias_id is null or i.payer_alias_id = p_payer_alias_id)
     and coalesce(i.status, '') not in ('void', 'credit_memo')
     and i.invoice_type is distinct from 'credit_memo'
     and coalesce(i.is_soft_deleted, false) = false
     and i.period_start is not null and i.period_end is not null
     and p_start is not null and p_end is not null
     and p_start <= i.period_end and p_end >= i.period_start
   order by i.period_start, i.number;
$$;

create or replace function public.invoice_period_overlap(
  p_profile_id uuid, p_payer_alias_id uuid, p_start date, p_end date)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.invoice_period_overlaps(p_profile_id, p_payer_alias_id, p_start, p_end));
$$;

comment on function public.invoice_period_overlap(uuid, uuid, date, date) is
  'True when any non-void, non-soft-deleted, non-credit-memo invoice on this billing profile overlaps [p_start, p_end] (start <= other_end AND end >= other_start). p_payer_alias_id NULL = any payer. The single overlap rule for every invoice generator.';

-- ---------------------------------------------------------------------------
-- 2. The ONE marked delivery setting for transfer final invoices
-- ---------------------------------------------------------------------------
create or replace function public.transfer_invoice_delivery_mode()
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  -- >>> THE ONE LINE TO CHANGE (open question for Leadership) <<<
  -- 'auto_send'       = queued, emailed ~15 minutes after creation (today's behaviour)
  -- 'hold_for_review' = not_sent, no scheduled send; accounting sends it by hand (like discharge)
  select 'auto_send'::text;
$$;

comment on function public.transfer_invoice_delivery_mode() is
  'Whether a transfer final invoice is emailed automatically (auto_send) or held for review (hold_for_review). Currently auto_send = unchanged behaviour. Change the one marked line in a new migration.';

-- ---------------------------------------------------------------------------
-- 3. One idempotent billing alert for accounting
-- ---------------------------------------------------------------------------
create or replace function public.invoice_overlap_alert_raise(
  p_profile_id uuid, p_resident_id uuid, p_facility_id uuid, p_llc_id text,
  p_ps date, p_pe date, p_amount numeric, p_source text, p_payer text default null)
returns uuid
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_key text := 'invoice_overlap:' || p_profile_id::text || ':' || p_ps::text || ':' || p_pe::text;
  v_name text; v_blockers text; v_first uuid; v_id uuid;
begin
  select string_agg(format('%s (%s to %s, $%s, %s)', o.invoice_number, o.period_start, o.period_end,
                           to_char(o.total, 'FM999999990.00'), o.status), '; ' order by o.period_start, o.invoice_number),
         (array_agg(o.invoice_id order by o.period_start, o.invoice_number))[1]
    into v_blockers, v_first
    from public.invoice_period_overlaps(p_profile_id, null, p_ps, p_pe) o;
  if v_blockers is null then return null; end if;

  select btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) into v_name
    from public.resident r where r.id = p_resident_id;

  insert into public.system_alert (alert_type, alert_domain, severity, notify_roles, resident_id, facility_id, llc_id,
                                   triggered_by_action, context_key, title, description, action_url,
                                   source_entity_type, source_entity_id, promotable)
  values ('invoice_period_overlap', 'billing', 'warning', array['accounting_manager'], p_resident_id, p_facility_id, p_llc_id,
          p_source, v_key,
          format('Invoice not created for %s: %s to %s overlaps an existing invoice', coalesce(v_name, 'resident'), p_ps, p_pe),
          format('The billing guard did NOT create a %s for %s%s covering %s to %s ($%s) because that period overlaps: %s. '
                 'Nothing was created, voided or credited. Accounting: decide by hand which invoice stands.',
                 p_source, coalesce(v_name, 'this resident'),
                 case when p_payer is not null then ' (' || p_payer || ')' else '' end,
                 p_ps, p_pe, to_char(coalesce(p_amount, 0), 'FM999999990.00'), v_blockers),
          case when p_resident_id is not null then '/residents/' || p_resident_id::text || '?tab=billing' else '/billing-activity' end,
          'accounting_invoice', v_first::text, false)
  on conflict (context_key) where resolved_at is null do nothing
  returning id into v_id;

  if v_id is null then
    select a.id into v_id from public.system_alert a where a.context_key = v_key and a.resolved_at is null limit 1;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. generate_transfer_final_invoice (live body; marked changes only)
-- ---------------------------------------------------------------------------
create or replace function public.generate_transfer_final_invoice(
  p_resident_id uuid, p_old_facility_id uuid, p_transfer_date date, p_issue_date date default current_date)
returns jsonb
language plpgsql
as $function$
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
    'hold_end', case when h.hold_end is not null then to_char(h.hold_end,'YYYY-MM-DD"T"HH24:MI:SSOF') else null end)),'[]'::jsonb)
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

    v_ps := greatest(v_cycle, v_assign_start, coalesce(prof.start_date, date '1900-01-01'));
    v_pe := v_last_day;
    if v_ps > v_pe then v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('invalid period %s > %s',v_ps,v_pe)); continue; end if;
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
      'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'));
  end loop;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,'old_facility',v_old_name,
    'relocated_to',v_new_name,'old_llc_id',v_old_llc,'transfer_date',to_char(p_transfer_date,'YYYY-MM-DD'),
    'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),
    'invoices_generated',jsonb_array_length(v_gen),'invoices_skipped',jsonb_array_length(v_skip),
    'invoices_overlap_skipped',v_overlaps,'message',case when v_overlaps > 0 then v_msgs else null end,
    'generated',v_gen,'skipped',v_skip);
end; $function$;

-- ---------------------------------------------------------------------------
-- 5. generate_discharge_final_invoice (live body; the overlap check only)
-- ---------------------------------------------------------------------------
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
    format('Final invoice — %s. %s | service %s to %s (%s day(s)).', v_reason, prof.payer_name, p_period_start, p_period_end, v_days),
    now()) returning id into v_inv_id;

  insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
  values (v_inv_id, prof.resident_id,
    format('%s — %s (%s to %s, %s days)', prof.payer_name, v_reason, p_period_start, p_period_end, v_days),
    'room_and_board', v_days, round(v_daily,2), v_amount, p_period_start, p_period_end);

  return jsonb_build_object('created',true,'invoice_number',v_number,'amount',v_amount,'days',v_days,
    'period_start',to_char(p_period_start,'YYYY-MM-DD'),'period_end',to_char(p_period_end,'YYYY-MM-DD'),
    'issue_date',to_char(v_issue,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'),
    'facility',v_fac_name,'llc_id',v_llc,'payer_name',prof.payer_name,'reason',v_reason);
end; $function$;

-- ---------------------------------------------------------------------------
-- 6. generate_admission_catchup_for_profile (live body; one added guard)
-- ---------------------------------------------------------------------------
create or replace function public.generate_admission_catchup_for_profile(
  p_profile_id uuid, p_run_date date default null)
returns jsonb
language plpgsql
as $function$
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
  if prof.start_date > v_run then return jsonb_build_object('created', false, 'reason', 'start_date is in the future'); end if;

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

  -- Overlap guard (new): the stub must not share a day with any live invoice on this profile.
  if public.invoice_period_overlap(p_profile_id, null, v_ps, v_pe) then
    return jsonb_build_object('created', false, 'reason', 'prorated period already invoiced'); end if;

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

-- ---------------------------------------------------------------------------
-- 7. generate_invoices_for_profile (live body; calendar check swapped, usage guard added)
-- ---------------------------------------------------------------------------
create or replace function public.generate_invoices_for_profile(
  p_profile_id uuid, p_run_date date default null)
returns jsonb
language plpgsql
as $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_is_reverse boolean; v_freq text; v_invoice_date date; v_anchor_date date;
  v_period jsonb; v_ps date; v_pe date; v_total_days int;
  v_fac_id uuid; v_fac_name text; v_llc text;
  v_daily numeric; v_amount numeric; v_due date; v_terms int;
  v_email text; v_delivery_status text; v_sched timestamptz;
  v_number text; v_inv_id uuid; v_next date; v_disp text;
  v_assignments jsonb; v_holds jsonb; v_segments jsonb; seg jsonb;
  v_seg_ps date; v_seg_pe date; v_seg_days int; v_seg_fac uuid; v_seg_llc text; v_seg_facname text;
  v_win_ps date; v_win_pe date; v_recup_stop date;
  v_prorate boolean; v_holdtype text; v_hold jsonb; v_adjdays numeric; v_was boolean;
  v_real int := 0; v_created int := 0; v_covered int := 0; v_out jsonb := '[]'::jsonb;
  v_overlap int := 0; v_blocked jsonb := '[]'::jsonb;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;
  if prof.status <> 'active' then
    return jsonb_build_object('created', false, 'reason', format('profile status=%s (must be active)', prof.status)); end if;

  -- Bed-lease safety net: for a bed-lease resident, SSC never bills the
  -- private-pay portion. Refuse here so any caller (recurring run, manual
  -- trigger, a script) gets the same answer and reason.
  if res.placement_type = 'bed_lease' and prof.billing_type = 'private_pay' then
    return jsonb_build_object('created', false,
      'reason', 'bed-lease resident: private-pay portion is collected by the facility, not SSC');
  end if;

  if al.canonical in ('kaiser','sutter') then
    if coalesce(prof.invoices_generated, 0) >= coalesce(prof.max_invoices, al.max_invoices, 2) then
      return jsonb_build_object('created', false, 'reason', 'LOA complete (max invoices generated)'); end if;
    return generate_loa_invoice(p_profile_id, coalesce(prof.invoices_generated, 0) + 1, v_run);
  end if;

  v_is_reverse := (al.billing_period_direction = 'reverse');
  v_freq := coalesce(prof.recurring_frequency, 'monthly');
  v_anchor_date := coalesce(prof.authorization_start_date, prof.start_date);
  v_invoice_date := prof.next_invoice_date;
  if v_invoice_date is null then return jsonb_build_object('created', false, 'reason', 'no next_invoice_date'); end if;
  v_period := compute_billing_period(v_invoice_date, v_freq, v_is_reverse, v_anchor_date);
  v_ps := (v_period->>'period_start')::date; v_pe := (v_period->>'period_end')::date;
  v_terms := coalesce(al.payment_terms_days,
    case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
         when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
  v_due := v_run + v_terms;
  v_daily := case when prof.rate_type = 'daily' then prof.rate_amount else prof.rate_amount / ((v_pe - v_ps) + 1) end;

  if al.billing_type = 'calendar_based' then
    if prof.start_date is not null and prof.start_date > v_ps then
      return jsonb_build_object('created', false, 'reason', format('start_date %s after period_start %s', prof.start_date, v_ps)); end if;
    if prof.end_date is not null and prof.end_date < v_pe then
      return jsonb_build_object('created', false, 'reason', format('end_date %s before period_end %s', prof.end_date, v_pe)); end if;
    if public.invoice_period_overlap(p_profile_id, null, v_ps, v_pe) then
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
      update billing_profile set next_invoice_date = v_next where id = p_profile_id;
      return jsonb_build_object('created', false, 'reason', 'period already covered — advanced next_invoice_date',
        'next_invoice_date', to_char(v_next, 'YYYY-MM-DD')); end if;

    select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id and a.start_date <= v_ps and (a.end_date is null or a.end_date >= v_ps)
    order by a.start_date desc limit 1;
    if v_fac_id is null then return jsonb_build_object('created', false, 'reason', format('no assignment active on %s', v_ps)); end if;

    v_total_days := (v_pe - v_ps) + 1;
    v_amount := case when prof.rate_type = 'monthly' then prof.rate_amount else round(v_daily * v_total_days, 2) end;
    v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''), '');
    if al.requires_manual_portal_upload or al.manual_only then v_delivery_status := 'portal_required'; v_email := null; v_sched := null;
    elsif v_email is not null then v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
    else v_delivery_status := 'manual_delivery_required'; v_sched := null; end if;

    v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
    insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
      number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
      status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
    values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
      v_number, v_run, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
      'open', 'standard', v_delivery_status, v_email, v_sched,
      format('Auto-generated %s invoice — %s | %s to %s | Full period (%sd)', v_freq, al.alias, v_ps, v_pe, v_total_days),
      now()) returning id into v_inv_id;
    v_disp := regexp_replace(coalesce(v_fac_name, ''), '^#\d+\s*', '');
    insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
    values (v_inv_id, prof.resident_id, format('%s–%s | %s | Full period (%sd)', v_ps, v_pe, v_disp, v_total_days),
      'room_and_board', v_total_days, round(v_daily, 2), v_amount, v_ps, v_pe);
    perform apply_held_cash_to_invoice(v_inv_id);
    v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
    update billing_profile set next_invoice_date = v_next where id = p_profile_id;
    return jsonb_build_object('created', true, 'path', 'calendar_based', 'invoice_number', v_number, 'amount', v_amount,
      'period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'),
      'date', to_char(v_run,'YYYY-MM-DD'), 'due_date', to_char(v_due,'YYYY-MM-DD'),
      'facility', v_fac_name, 'llc_id', v_llc, 'delivery_status', v_delivery_status,
      'next_invoice_date', to_char(v_next,'YYYY-MM-DD'));
  end if;

  if al.billing_type = 'usage_based' then
    v_prorate := coalesce(al.proration_allowed, true);
    v_holdtype := coalesce(al.hold_adjustment_type, 'none');

    select coalesce(jsonb_agg(jsonb_build_object(
      'start_date', to_char(a.start_date,'YYYY-MM-DD'),
      'end_date', case when a.end_date is not null then to_char(a.end_date,'YYYY-MM-DD') else null end,
      'facility_id', f.id::text, 'facility_name', f.name, 'llc_id', f.llc_id) order by a.start_date), '[]'::jsonb)
    into v_assignments
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id;

    select coalesce(jsonb_agg(jsonb_build_object(
      'hold_start', to_char(h.hold_start at time zone 'America/Los_Angeles','YYYY-MM-DD"T"HH24:MI:SS'),
      'hold_end', case when h.hold_end is not null then to_char(h.hold_end at time zone 'America/Los_Angeles','YYYY-MM-DD"T"HH24:MI:SS') else null end,
      'hold_reason', h.hold_reason)), '[]'::jsonb)
    into v_holds
    from resident_hold_event h
    where h.resident_id = prof.resident_id and h.status in ('active','returned');

    v_win_ps := greatest(v_ps, coalesce(prof.start_date, v_ps));
    v_win_pe := v_pe;

    v_recup_stop := recuperative_stop_date(p_profile_id);
    if v_recup_stop is not null then
      if v_win_ps > v_recup_stop then
        return jsonb_build_object('created', false, 'path', 'usage_based',
          'reason', format('recuperative coverage ended %s — period %s..%s is entirely past the 90-day cap',
                           v_recup_stop, v_win_ps, v_pe),
          'recup_stop_date', to_char(v_recup_stop, 'YYYY-MM-DD'));
      end if;
      v_win_pe := least(v_win_pe, v_recup_stop);
    end if;

    v_segments := derive_usage_based_segments(v_win_ps, v_win_pe, v_assignments, null, null, null);

    for seg in select value from jsonb_array_elements(v_segments) as value loop
      if (seg->>'llc_id') is null then continue; end if;
      v_seg_ps := (seg->>'period_start')::date; v_seg_pe := (seg->>'period_end')::date;
      v_seg_days := (seg->>'days')::int; v_seg_fac := (seg->>'facility_id')::uuid;
      v_seg_llc := seg->>'llc_id'; v_seg_facname := seg->>'facility_name';
      v_real := v_real + 1;
      if exists (select 1 from accounting_invoice where billing_profile_id = p_profile_id and status <> 'void'
                 and period_start = v_seg_ps and period_end = v_seg_pe) then
        v_covered := v_covered + 1; continue;
      end if;
      if v_prorate then
        v_hold := apply_hold_adjustment(v_seg_ps, v_seg_pe, v_seg_days, v_holds, v_holdtype, v_daily);
      else
        v_hold := jsonb_build_object('adjusted_amount', round(v_daily * v_seg_days, 2), 'adjusted_days', v_seg_days, 'was_adjusted', false);
      end if;
      v_amount := (v_hold->>'adjusted_amount')::numeric;
      v_adjdays := (v_hold->>'adjusted_days')::numeric;
      v_was := (v_hold->>'was_adjusted')::boolean;
      -- OVERLAP GUARD (new): the exact-period check above only catches an identical period. A segment
      -- that shares a day with ANY other live invoice on this profile would bill those days twice.
      -- Do not create it; raise one alert; leave next_invoice_date where it is (see v_created + v_covered below).
      if public.invoice_period_overlap(p_profile_id, null, v_seg_ps, v_seg_pe) then
        v_overlap := v_overlap + 1;
        v_blocked := v_blocked || jsonb_build_object('period_start', to_char(v_seg_ps,'YYYY-MM-DD'),
          'period_end', to_char(v_seg_pe,'YYYY-MM-DD'), 'would_be_amount', v_amount,
          'alert_id', public.invoice_overlap_alert_raise(p_profile_id, prof.resident_id, v_seg_fac, v_seg_llc,
                        v_seg_ps, v_seg_pe, v_amount, 'monthly invoice', al.alias));
        continue;
      end if;
      v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''), '');
      if al.requires_manual_portal_upload or al.manual_only then v_delivery_status := 'portal_required'; v_email := null; v_sched := null;
      elsif v_email is not null then v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
      else v_delivery_status := 'manual_delivery_required'; v_sched := null; end if;
      v_number := claim_invoice_number(v_seg_llc, extract(year from v_run)::int);
      insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
        number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
        status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
      values (v_seg_llc, v_seg_fac, prof.resident_id, p_profile_id, prof.payer_alias_id,
        v_number, v_run, v_due, v_seg_ps, v_seg_pe, v_amount, 0, v_amount, v_amount, 0,
        'open', 'standard', v_delivery_status, v_email, v_sched,
        format('Auto-generated %s invoice — %s | %s to %s | %s%s', v_freq, al.alias, v_seg_ps, v_seg_pe,
               case when v_was then format('%s/%sd (hold-adj)', v_adjdays, v_seg_days) else format('%sd', v_seg_days) end,
               case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end),
        now()) returning id into v_inv_id;
      v_disp := regexp_replace(coalesce(v_seg_facname, ''), '^#\d+\s*', '');
      insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
      values (v_inv_id, prof.resident_id,
        format('%s–%s | %s | %s', v_seg_ps, v_seg_pe, v_disp,
               case when v_was then format('%s/%sd (hold-adj)', v_adjdays, v_seg_days) else format('%sd', v_seg_days) end),
        'room_and_board', case when v_was then v_adjdays else v_seg_days end, round(v_daily,2), v_amount, v_seg_ps, v_seg_pe);
      perform apply_held_cash_to_invoice(v_inv_id);
      v_created := v_created + 1;
      v_out := v_out || jsonb_build_object('invoice_number', v_number, 'llc_id', v_seg_llc, 'facility', v_seg_facname,
        'period_start', to_char(v_seg_ps,'YYYY-MM-DD'), 'period_end', to_char(v_seg_pe,'YYYY-MM-DD'),
        'days', v_seg_days, 'billed_days', v_adjdays, 'amount', v_amount, 'hold_adjusted', v_was);
    end loop;

    if v_real > 0 and (v_created + v_covered) = v_real then
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
      update billing_profile set next_invoice_date = v_next where id = p_profile_id;
    end if;

    return jsonb_build_object('created', v_created > 0, 'path', 'usage_based',
      'period', format('%s → %s', v_ps, v_pe), 'segments_total', v_real,
      'invoices_created', v_created, 'invoices_preexisting', v_covered,
      'invoices_overlap_skipped', v_overlap, 'overlap_blocked', v_blocked,
      'invoices', v_out, 'next_invoice_date', case when v_next is not null then to_char(v_next,'YYYY-MM-DD') else to_char(prof.next_invoice_date,'YYYY-MM-DD') end);
  end if;

  return jsonb_build_object('created', false, 'reason', format('unsupported billing_type: %s', al.billing_type));
end; $function$;

-- ---------------------------------------------------------------------------
-- 8. Grants for the new functions (the replaced ones keep theirs)
-- ---------------------------------------------------------------------------
revoke all on function public.invoice_period_overlaps(uuid, uuid, date, date) from public, anon;
revoke all on function public.invoice_period_overlap(uuid, uuid, date, date) from public, anon;
revoke all on function public.transfer_invoice_delivery_mode() from public, anon;
revoke all on function public.invoice_overlap_alert_raise(uuid, uuid, uuid, text, date, date, numeric, text, text) from public, anon;
grant execute on function public.invoice_period_overlaps(uuid, uuid, date, date) to authenticated, service_role;
grant execute on function public.invoice_period_overlap(uuid, uuid, date, date) to authenticated, service_role;
grant execute on function public.transfer_invoice_delivery_mode() to authenticated, service_role;
grant execute on function public.invoice_overlap_alert_raise(uuid, uuid, uuid, text, date, date, numeric, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
