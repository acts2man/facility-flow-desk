-- TKT-01086: rides for a resident with no PNI account, where staff drive them and
-- the home covers the cost for now and wants it back later (e.g. from the wrap).
--
-- Additive only:
--   * who_pays gains 'home_covered'. The generated payout_status already maps any
--     payer other than llc / resident_rp+backbill to 'excluded', so such a ride is
--     never offered for a driver payout; transport_ride_pni_sync only acts on
--     resident_rp + backbill, so no PNI charge is made. Neither is changed here.
--   * covered_charge: what the home is covering, kept apart from the generated
--     ride_total (which is the driver's figure). Required (> 0) exactly when
--     who_pays = 'home_covered'.
--   * covered_recovered_on / covered_recovered_note: when it was recovered. Only
--     allowed on a home-covered ride.
-- No row changes: every existing ride has who_pays in the old list and these new
-- columns NULL, which satisfies both checks. Who can read / write: unchanged, the
-- same as every other resident_transportation column (no policy or grant change).

alter table public.resident_transportation
  add column if not exists covered_charge numeric,
  add column if not exists covered_recovered_on date,
  add column if not exists covered_recovered_note text;

alter table public.resident_transportation
  drop constraint if exists resident_transportation_who_pays_check;
alter table public.resident_transportation
  add constraint resident_transportation_who_pays_check
  check (who_pays is null or who_pays = any (array['llc', 'resident_rp', 'motivecare', 'home_covered']));

alter table public.resident_transportation
  drop constraint if exists resident_transportation_home_covered_check;
alter table public.resident_transportation
  add constraint resident_transportation_home_covered_check
  check (
    ((who_pays is not distinct from 'home_covered') = (covered_charge is not null))
    and (covered_charge is null or covered_charge > 0)
    and ((who_pays is not distinct from 'home_covered')
         or (covered_recovered_on is null and covered_recovered_note is null))
    and (covered_recovered_note is null or char_length(covered_recovered_note) <= 500)
  );
