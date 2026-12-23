-- Resolve one stale billing-gap alert (data only, no schema change).
--
-- Alert 3b580da2-1541-489c-bcd5-0c4269aed259 (billing_gap_detected, raised 2026-12-20 03:30 PT, observe mode)
-- says the Private Pay (Resident's Portion) profile 21183e00-277f-4554-a567-95317fd9ae00 (T.C., LLC-0003) has
-- 2027-01-01..2027-01-31 unbilled. It was raised before the 05:00 billing run that same morning, which created
-- invoice LLC0003-INV-2026-0220 for exactly that period (read on live 2026-12-23). Nothing is unbilled.
--
-- Guarded: resolves only that alert, only while it is still open, and only if a non-void invoice on that
-- profile covers 2027-01-01..2027-01-31. Otherwise it does nothing and says why. Touches no invoice.

do $$
declare
  v_covered boolean;
  v_n int;
begin
  select exists (
    select 1 from public.accounting_invoice i
    where i.billing_profile_id = '21183e00-277f-4554-a567-95317fd9ae00'::uuid
      and i.period_start <= date '2027-01-01' and i.period_end >= date '2027-01-31'
      and coalesce(i.status, '') <> 'void' and coalesce(i.status, '') <> 'voided'
  ) into v_covered;

  if not v_covered then
    raise notice 'stale gap alert NOT resolved: no invoice covers January on the profile';
    return;
  end if;

  update public.system_alert
     set resolved_at = now(),
         resolved_by = 'System',
         resolved_notes = 'System: January 2027 is invoiced (LLC0003-INV-2026-0220). The gap check ran before the billing run that created it.'
   where id = '3b580da2-1541-489c-bcd5-0c4269aed259'::uuid
     and resolved_at is null
     and alert_type = 'billing_gap_detected';
  get diagnostics v_n = row_count;
  raise notice 'stale gap alert resolved: % row(s)', v_n;
end $$;
