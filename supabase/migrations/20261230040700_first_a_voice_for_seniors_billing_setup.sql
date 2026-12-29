-- One resident's billing set up with the payer added in 20261230010600 (Leadership approved the two bills on 2026-12-29).
--   1. A Voice for Seniors profile: daily rate, billed on the last day of each month from the move-in date.
--   2. Resident's Portion profile: monthly rate, billed on the 20th for the next month.
--   3. The move-in invoice for the Resident's Portion (move-in month plus the month already due), queued to email.
--   4. The placement company item for this payer closed at $0: no placement fee is owed.
-- No rate is written here: both rates are read from the resident's own policy note and must add up to the total stated there.
-- Any surprise (already set up, note changed, totals off, a function missing) undoes everything in this block and only
-- warns, so it can never stop a deploy. Running it twice changes nothing.
do $setup$
declare
  k_res constant uuid := 'dddd2c22-b5e3-48c5-bb36-1f34cb50518d';
  k_policy constant uuid := '33ee971c-a869-46ea-a88a-077e5773156c';
  k_item constant uuid := '99e1a0f4-551d-4d18-b750-9d22d0bf71ac';
  k_start constant date := '2026-12-01';
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  r resident%rowtype; av payer_alias%rowtype; pp payer_alias%rowtype;
  v_note text; v_daily numeric; v_private numeric; v_total numeric;
  p_av uuid; p_pp uuid; v_res jsonb; v_inv accounting_invoice%rowtype; n int;
begin
  select * into r from resident where id = k_res for update;
  if not found then raise notice 'billing setup: resident not in this database, nothing to do'; return; end if;
  if exists (select 1 from billing_profile where resident_id = k_res) then
    raise notice 'billing setup: profiles already exist, nothing changed'; return; end if;

  if r.status <> 'active' or r.move_in_date is distinct from k_start or r.placement_type is not null
     or nullif(btrim(r.responsible_party_email), '') is null then
    raise exception 'resident is not as read on 2026-12-29'; end if;
  if v_today not between date '2026-12-29' and date '2027-01-15' then raise exception 'outside the approved dates'; end if;
  if exists (select 1 from accounting_invoice where resident_id = k_res) then raise exception 'resident already has invoices'; end if;
  if exists (select 1 from resident_hold_event where resident_id = k_res) then raise exception 'resident has a hold on file'; end if;

  select * into av from payer_alias where canonical = 'a_voice_for_seniors' and active;
  if not found or av.billing_type <> 'usage_based' or av.hold_adjustment_type <> 'hospitalization_only'
     or av.invoice_schedule <> 'last_day_of_month' or av.invoice_form_template is null or av.invoice_email is null then
    raise exception 'payer is not set up as expected'; end if;
  select * into pp from payer_alias where canonical = 'private_pay' and active;
  if not found or pp.billing_type <> 'calendar_based' then raise exception 'resident portion payer not as expected'; end if;

  select notes into v_note from insurance_policy where id = k_policy and resident_id = k_res and status = 'active';
  v_daily   := replace(substring(v_note from '\$([0-9,]+\.?[0-9]*)/ *day'), ',', '')::numeric;
  v_private := replace(substring(v_note from 'Private Portion: *\$([0-9,]+\.?[0-9]*)'), ',', '')::numeric;
  v_total   := replace(substring(v_note from 'Total Rate: *\$([0-9,]+\.?[0-9]*)'), ',', '')::numeric;
  if v_daily is null or v_private is null or v_total is null or v_daily <= 0 or v_private <= 0
     or v_daily * 30 + v_private <> v_total then raise exception 'the policy note does not add up'; end if;

  insert into billing_profile (resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms,
      start_date, status, billing_active, is_primary, recurring_enabled, recurring_frequency, next_invoice_date, activation_mode,
      authorization_required, authorization_start_date, late_fee_enabled, go_live_date, billing_setup_complete)
    values (k_res, av.id, av.alias, av.canonical, 'long_term', 'daily', v_daily, 'net_30',
      k_start, 'active', true, true, true, 'monthly', '2026-12-31', 'new_move_in', true, k_start, false, k_start, true)
    returning id into p_av;
  insert into billing_profile (resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms,
      start_date, status, billing_active, is_primary, recurring_enabled, recurring_frequency, next_invoice_date, activation_mode,
      late_fee_enabled, go_live_date, billing_setup_complete)
    values (k_res, pp.id, pp.alias, 'PrivatePay', 'private_pay', 'monthly', v_private, 'net_15',
      k_start, 'active', true, false, true, 'monthly', '2027-01-20', 'new_move_in', false, k_start, true)
    returning id into p_pp;

  -- The CRM's own move-in function, the same bill the activation screen makes.
  v_res := generate_admission_catchup_for_profile(p_pp, v_today);
  if coalesce((v_res->>'created')::boolean, false) is not true then raise exception 'move-in invoice not created: %', v_res->>'reason'; end if;
  select * into strict v_inv from accounting_invoice where resident_id = k_res;
  if v_inv.billing_profile_id <> p_pp or v_inv.total <> 2 * v_private or v_inv.balance <> v_inv.total
     or v_inv.period_start <> k_start or v_inv.period_end <> date '2027-01-31' or v_inv.status <> 'open'
     or v_inv.delivery_status <> 'queued' or lower(btrim(v_inv.delivery_email)) <> lower(btrim(r.responsible_party_email))
     or v_inv.customer_id is null then raise exception 'move-in invoice is not the approved bill'; end if;

  -- Same total, worded as the two whole months it is (the function writes 62 days x a rounded daily rate).
  update invoice_line_item set description = 'Resident''s portion, Dec 2026 and Jan 2027 (2 months)',
         quantity = 2, unit_price = v_private
   where invoice_id = v_inv.id and amount = v_inv.total;
  get diagnostics n = row_count; if n <> 1 then raise exception 'expected one invoice line, found %', n; end if;

  update accounting_invoice set notes = 'Move-in invoice: resident''s portion for Dec 2026 and Jan 2027 (2 months)' where id = v_inv.id;

  if (select next_invoice_date from billing_profile where id = p_av) is distinct from date '2026-12-31'
     or (select next_invoice_date from billing_profile where id = p_pp) is distinct from date '2027-01-20' then
    raise exception 'next invoice dates moved'; end if;

  update placement_company_item set state = 'paid', amount = 0, paid_on = v_today, state_changed_at = now(), updated_at = now(),
         note = 'Not owed: we do not pay this company a placement fee. Closed at $0, no payment was made.'
   where id = k_item and resident_id = k_res and state = 'needs_terms' and amount is null
     and check_register_id is null and contractor_payment_id is null;
  get diagnostics n = row_count; if n <> 1 then raise exception 'placement company item is not as read'; end if;

  -- The wizard adds payers again if someone reopens it, so the open reminder says billing is done.
  update system_alert set description = description || ' Billing is already set up: do not add the payers again.', updated_at = now()
   where context_key = 'activation_incomplete_' || k_res::text and resolved_at is null;

  insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
  select k_res::text, 'billing_profile', x.id::text, 'billing_profile_created',
         jsonb_build_object('rate_amount', x.rate_amount, 'rate_type', x.rate_type, 'start_date', x.start_date, 'next_invoice_date', x.next_invoice_date)::text,
         'System', now(), 'Set up from the rates on the resident''s policy note. Approved by Leadership 2026-12-29.'
    from billing_profile x where x.id in (p_av, p_pp);
  raise notice 'billing setup: 2 profiles, invoice % created and queued', v_inv.number;
exception when others then
  raise warning 'billing setup NOT applied, nothing changed: % (%)', sqlerrm, sqlstate;
end $setup$;
