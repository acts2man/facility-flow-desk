-- Retire the bed lease homes (program ended 2026-11-30; Leadership decision
-- 2026-12-19). Data only, nothing deleted, undoable by setting the values back.
--
--   * facility.status 'active' -> 'inactive' for the 17 homes of type
--     'bed_lease', so they drop out of home pickers and active-home lists.
--   * bed_lease_facility.outreach_status -> 'program_closed' for every
--     arrangement_type 'bed_lease' record (the 17 plus La Field Home Care),
--     so the Room & Board page lists them only under its history view.
--
-- NOT touched: the room and board home (facility type 'room_and_board',
-- 19cd7c9f-...) and its bed_lease_facility record, residents, assignments,
-- beds, invoices, payments, payout obligations / payments / rates, vendors.
-- Open MasterCare invoices for these homes stay open and keep their facility.
do $$
declare
  v_rb uuid := '19cd7c9f-c468-4ac3-ac71-a6a905e07046';
  v_rb_before text;
  v_rb_after text;
  v_money_before text;
  v_money_after text;
  v_fac int;
  v_blf int;
begin
  if exists (
    select 1 from assignment a
      join bed b on b.id = a.bed_id
      join room r on r.id = b.room_id
      join facility f on f.id = r.facility_id
     where f.facility_type = 'bed_lease' and a.status = 'active'
  ) then
    raise exception 'A bed lease home still has an active resident; not retiring';
  end if;

  select md5(f::text || coalesce((select string_agg(x::text, '|' order by x.id) from bed_lease_facility x where x.facility_id = v_rb), ''))
    into v_rb_before from facility f where f.id = v_rb;

  select md5(
      coalesce((select string_agg(i::text, '|' order by i.id) from accounting_invoice i
                  join facility f on f.id = i.facility_id where f.facility_type = 'bed_lease'), '')
   || coalesce((select string_agg(o::text, '|' order by o.id) from bed_lease_payout_obligation o), ''))
    into v_money_before;

  update facility
     set status = 'inactive'
   where facility_type = 'bed_lease'
     and status = 'active'
     and id <> v_rb;
  get diagnostics v_fac = row_count;

  update bed_lease_facility
     set outreach_status = 'program_closed',
         notes = concat_ws(E'\n', nullif(notes, ''),
                 'Bed lease program ended 11/30/2026; home retired 12/19/2026 (System, Leadership decision). Kept for balances, payout history and 1099-MISC.')
   where arrangement_type = 'bed_lease'
     and coalesce(outreach_status, '') <> 'program_closed'
     and (facility_id is null or facility_id <> v_rb);
  get diagnostics v_blf = row_count;

  select md5(f::text || coalesce((select string_agg(x::text, '|' order by x.id) from bed_lease_facility x where x.facility_id = v_rb), ''))
    into v_rb_after from facility f where f.id = v_rb;

  select md5(
      coalesce((select string_agg(i::text, '|' order by i.id) from accounting_invoice i
                  join facility f on f.id = i.facility_id where f.facility_type = 'bed_lease'), '')
   || coalesce((select string_agg(o::text, '|' order by o.id) from bed_lease_payout_obligation o), ''))
    into v_money_after;

  if v_rb_before is distinct from v_rb_after then
    raise exception 'Room and board home changed; aborting';
  end if;
  if v_money_before is distinct from v_money_after then
    raise exception 'Invoices or payout obligations changed; aborting';
  end if;

  raise notice 'retired % homes, closed % bed lease records', v_fac, v_blf;
end $$;
