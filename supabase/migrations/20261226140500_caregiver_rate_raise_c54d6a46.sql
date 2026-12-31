-- Data fix (one caregiver): raise the default day rate from $170 to $180 (Leadership
-- decision), home #6 (Legacy Senior Care LLC / LLC-0007).
--
-- Leadership decision (2026-12-24): the raise starts with the current pay period
-- (12/12-12/25, paid 12/31). The CRM keeps one current rate per person
-- (the home's role-row rate, else staff.pay_rate), so every day not yet
-- paid is priced at the new rate when the 12/31 payout is run. At the time of this
-- change the unpaid days are 12/12-12/22 (11 approved reports); every earlier day
-- is already paid and is not touched.
--
-- Only staff.pay_rate changes. The worker's two staff_role_assignment rows carry no
-- rate of their own (they use the default), so no home override is needed.
--
-- Safe to re-run: changes the row only while it still reads 170 / daily.
-- Proof: same block run on live inside a transaction ending in RAISE EXCEPTION
-- (rolled back, 2026-12-24): one row changed, rate reads 180 daily, every other staff
-- row's rate unchanged (checksum before = after). No home override exists, so every
-- home falls back to this rate.
do $$
declare
  c_staff constant uuid := 'c54d6a46-3c33-4933-87b4-d1d04a1c0d1e';
  n int;
begin
  if exists (select 1 from public.staff_role_assignment
              where staff_id = c_staff and status = 'active' and pay_rate is not null) then
    raise notice 'skip: this worker now has a home-specific rate; review by hand';
    return;
  end if;

  update public.staff
     set pay_rate = 180
   where id = c_staff
     and pay_rate = 170
     and pay_rate_type = 'daily';
  get diagnostics n = row_count;

  if n = 0 then
    raise notice 'skip: rate is no longer 170 daily (already changed?)';
  else
    raise notice 'rate raised to 180 daily';
  end if;
end $$;
