-- Transportation Payouts "Paid" tab: a read-only history of transportation payouts.
--
-- public.transport_payout_history(p_limit) returns every transportation payout
-- (contractor_payment.payment_type = 'transportation'), newest first:
--   * pay date, status (recorded / voided), method, reference, total
--   * the PAYEE: the vendor the check was written to (vendor display name, else
--     vendor name). The staff name is only a last-resort fallback when a payout
--     has no vendor at all.
--   * the PAYING company (contractor_payment.llc_id) and its name
--   * the rides, taken from the payout's OWN saved snapshot
--     (contractor_payment.transport_ride_snapshot, written once by
--     record_transport_payout and never changed), NOT from the rides' live link.
--     A voided payout clears that link, so the snapshot is what keeps a voided
--     payout's rides visible. Each ride: date, resident, COST company, amount.
--   * ride_list_recorded = false for payouts with no snapshot (the 15 older
--     payouts copied from the check register or typed by hand); the page says
--     "ride list not recorded" for those.
--
-- Access: contractor_payment and vendor are finance-only at the RLS layer, but
-- Transportation Payouts is open to app manager / executive director / office
-- manager (can_run_payout()), who may not have finance access. So this is
-- SECURITY DEFINER, gated exactly like transport_driver_pay_info() and
-- transport_payee_names(): payout tier OR finance access, 42501 for anyone
-- else, no anon grant.
--
-- READ ONLY. STABLE. Writes nothing and changes nothing in recording, voiding
-- or restoring (no trigger, table or existing function is touched).

create or replace function public.transport_payout_history(p_limit int default 300)
returns table (
  payout_id          uuid,
  pay_date           date,
  status             text,
  payee_name         text,
  paying_llc_id      text,
  paying_llc_name    text,
  method             text,
  reference          text,
  net_amount         numeric,
  period_start       date,
  period_end         date,
  source             text,
  ride_list_recorded boolean,
  ride_count         int,
  rides              jsonb
)
language plpgsql stable security definer
set search_path to 'public'
as $$
begin
  if not (public.can_run_payout() or public.has_finance_access()) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  return query
    select cp.id,
           cp.pay_date,
           cp.status,
           coalesce(nullif(btrim(v.display_name), ''),
                    nullif(btrim(v.name), ''),
                    nullif(btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, '')), ''),
                    '—'),
           cp.llc_id,
           coalesce(l.name, cp.llc_id),
           cp.method,
           cp.reference,
           cp.net_amount,
           cp.period_start,
           cp.period_end,
           cp.source,
           coalesce(jsonb_typeof(cp.transport_ride_snapshot) = 'object' and cp.transport_ride_snapshot <> '{}'::jsonb, false),
           case when jsonb_typeof(cp.transport_ride_snapshot) = 'object'
                then (select count(*)::int from jsonb_object_keys(cp.transport_ride_snapshot))
                else 0 end,
           case when jsonb_typeof(cp.transport_ride_snapshot) = 'object' then
             coalesce((
               select jsonb_agg(jsonb_build_object(
                        'ride_id',          e.key,
                        'appointment_date', e.value->>'appointment_date',
                        'resident_id',      e.value->>'resident_id',
                        'resident_name',    coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'Resident'),
                        'cost_llc_id',      e.value->>'llc_id',
                        'cost_llc_name',    coalesce(cl.name, e.value->>'llc_id'),
                        'amount',           nullif(e.value->>'ride_total', '')::numeric,
                        'who_pays',         e.value->>'who_pays')
                      order by e.value->>'appointment_date', e.key)
                 from jsonb_each(cp.transport_ride_snapshot) e
                 left join public.resident res on res.id::text = e.value->>'resident_id'
                 left join public.llc cl on cl.llc_id = e.value->>'llc_id'
             ), '[]'::jsonb)
           else '[]'::jsonb end
      from public.contractor_payment cp
      left join public.vendor v  on v.id = cp.vendor_id
      left join public.staff  st on st.id = cp.staff_id
      left join public.llc    l  on l.llc_id = cp.llc_id
     where cp.payment_type = 'transportation'
     order by cp.pay_date desc nulls last, cp.created_at desc, cp.id
     limit least(greatest(coalesce(p_limit, 300), 1), 1000);
end $$;

comment on function public.transport_payout_history(int) is
  'Transportation Payouts "Paid" tab: every transportation payout, newest first, with payee (vendor), paying company, total, status and the rides from the payout''s own saved snapshot (so voided payouts keep their rides). Read-only. SECURITY DEFINER because contractor_payment and vendor are finance-only while the page is open to the payout tier; gated like transport_driver_pay_info().';

revoke all on function public.transport_payout_history(int) from public, anon;
grant execute on function public.transport_payout_history(int) to authenticated;
