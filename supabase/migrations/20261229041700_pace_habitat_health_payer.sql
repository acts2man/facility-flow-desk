-- PACE payer setup: "Habitat Health (PACE)" (canonical habitat_health_pace) and its accounting customer.
-- PACE gets one payer per PACE organization, named "<Organization> (PACE)" so they sort together (owner rule).
-- Program-funded: billed in arrears, by days of occupancy, only through the discharge date. Habitat takes claims on
-- paper or through a clearinghouse, not by email, so no invoice email is set and nothing for this payer is ever
-- auto-emailed. Guarded: both inserts are skipped if the payer / customer already exist. Writes no resident,
-- profile or invoice.

-- ---------- 1. payer + customer ----------
insert into public.payer_alias (id, alias, canonical, category, active, billing_type, prepaid, proration_allowed,
  move_in_proration_allowed, move_out_proration_allowed, hold_adjustment_type, invoice_schedule, billing_period_direction,
  billing_calculation_method, manual_only, automation_enabled, rate_type, payment_terms_days, authorization_required,
  collections_track, notes)
select '9d02619c-017c-4249-8c82-ba8ba9301ea5', 'Habitat Health (PACE)', 'habitat_health_pace', 'insurance', true,
  'usage_based', false, true, true, true, 'none', 'last_day_of_month', 'reverse', 'prorate_by_days', false, true,
  'monthly', 30, true, 'program_slow',
  'PACE organization (Tungsten Health Holdings, LLC dba Habitat Health). Patient-specific Letter of Agreement (LOA) per member: up to the LOA monthly rate, billed monthly in arrears through the discharge date. Claims are due within 60 calendar days of the date of service; pays within 30 days of a complete claim. Submit electronically through a clearinghouse (payer ID MPSAB) or on paper to Meridian PACE Solutions, PO Box 159, Roseburg, OR 97470. Attach a copy of the LOA to every invoice and show the member ID. No invoice email: never auto-emailed.'
where not exists (select 1 from public.payer_alias where canonical = 'habitat_health_pace' or lower(alias) = lower('Habitat Health (PACE)'));

insert into public.accounting_customer (id, llc_id, name, canonical_key, payer_type, is_active)
select 'b1d71db4-418b-4dd2-8f90-b5ed7b00c190', null, 'Habitat Health (PACE)', 'habitat_health_pace', 'insurance', true
where not exists (select 1 from public.accounting_customer where canonical_key = 'habitat_health_pace');

