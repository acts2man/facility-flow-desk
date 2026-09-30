-- 1) Habitat Health (PACE) payer alias
insert into public.payer_alias (
  alias, canonical, category, active,
  billing_type, prepaid, proration_allowed,
  move_in_proration_allowed, move_out_proration_allowed,
  billing_calculation_method, invoice_schedule, billing_period_direction,
  hold_adjustment_type, requires_manual_portal_upload, manual_only,
  automation_enabled, alert_bookkeeping_on_generation,
  payment_terms_days, default_rate, rate_type, rate_locked,
  authorization_required, auto_renewal_required, renewal_period_months,
  requires_secondary_profile, collections_track, late_fee_enabled,
  invoice_email, portal_label, portal_notes, notes
) values (
  'Habitat Health (PACE)', 'habitat_health_pace', 'insurance', true,
  'usage_based', false, true,
  true, true,
  'prorate_by_days', 'last_day_of_month', 'reverse',
  'none', true, false,
  true, true,
  30, null, 'monthly', false,
  true, false, 12,
  true, 'program_slow', false,
  null,
  'Meridian PACE Solutions - payer ID MPSAB',
  'Submit electronically through a clearinghouse using payer ID MPSAB, or on paper to Meridian PACE Solutions, PO Box 159, Roseburg OR 97470. Claims are due within 60 calendar days of the date of service. A copy of the member LOA must be attached to every invoice or the claim can be denied. No invoice email or portal provided as of this writing.',
  'PACE plan operated by Tungsten Health Holdings LLC dba Habitat Health. Patient-specific Letter of Agreement per member: rate, authorized dates and covered ALW tier come from each member LOA, not from a program rate. Payment is the lesser of billed charges or the monthly cap in that member Exhibit A. The agreement does NOT auto-renew; extension requires a written agreement signed by both parties. Member share of cost is billed on a paired Private Pay (Resident''s Portion) profile and stays at $0 until Habitat provides the SOC.'
)
on conflict do nothing;

-- 2) Recurring flags for PACE profiles.
--    PACE primary: recurring always on.
--    Paired resident portion: on only when the amount is 0.01 or more.
create or replace function public.sync_pace_recurring_flags()
returns trigger
language plpgsql
as $$
declare
  v_canonical text;
begin
  select pa.canonical into v_canonical
    from public.payer_alias pa
   where pa.id = NEW.payer_alias_id;

  if v_canonical = 'habitat_health_pace' then
    NEW.recurring_enabled := true;
    return NEW;
  end if;

  if v_canonical = 'private_pay'
     and exists (
       select 1
         from public.billing_profile bp
         join public.payer_alias pa2 on pa2.id = bp.payer_alias_id
        where bp.resident_id = NEW.resident_id
          and bp.id <> NEW.id
          and pa2.canonical = 'habitat_health_pace'
          and bp.billing_active = true
          and coalesce(bp.is_soft_deleted, false) = false
     )
  then
    NEW.recurring_enabled := (coalesce(NEW.rate_amount, 0) >= 0.01);
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_sync_pace_recurring_flags on public.billing_profile;
drop trigger if exists aa_sync_pace_recurring_flags on public.billing_profile;
create trigger aa_sync_pace_recurring_flags
  before insert or update of rate_amount, payer_alias_id, billing_active
  on public.billing_profile
  for each row
  execute function public.sync_pace_recurring_flags();

comment on function public.sync_pace_recurring_flags() is
  'Sets recurring_enabled for PACE profiles and their paired resident-portion profiles. Trigger is named aa_ so it fires before billing_profile_bed_lease_private_pay_guard, which retains final say on recurring_enabled.';

NOTIFY pgrst, 'reload schema';
