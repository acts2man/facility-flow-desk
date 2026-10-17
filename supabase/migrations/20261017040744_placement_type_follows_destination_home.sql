-- resident.placement_type follows the destination home on every move
-- (owner rule, 2026-10-17), plus the one-row correction for Robert Single.
--
-- Background. Only the resident edit form ever wrote placement_type. Every move
-- path goes through public.sync_resident_from_assignment():
--   • transfer_resident()          — the Transfer dialog (TransferDialog.jsx)
--   • the Assignments page          — src/pages/Assignments.jsx
--   • convert-to-resident           — src/components/leads/ConvertToResidentDialog.jsx
-- and that function copied facility / room / bed / llc_id but never
-- placement_type. So a resident moved out of a bed-lease home kept 'bed_lease'
-- (Robert Single, Northern Care Facility -> #10 on 10/14), which keeps the
-- bed-lease private-pay billing guards on and hides him from the birthday list.
--
-- 1. sync_resident_from_assignment(): the body below is the live definition
--    VERBATIM (read from the database 2026-10-17) plus one rule, from the
--    DESTINATION home's facility.facility_type:
--      into a bed-lease home            -> 'bed_lease'
--      out of one (value was bed_lease)  -> 'in_house'
--      any other move                    -> value left alone (NULL stays NULL,
--                                           'in_house' / 'transferred' stay)
--    Signature, language (plpgsql), SECURITY INVOKER and grants unchanged
--    (CREATE OR REPLACE keeps the existing grants).
--    It does NOT switch billing: a private-pay profile that the
--    billing_profile_bed_lease_private_pay_guard trigger locked off stays off
--    until staff re-enable it. run_recurring_billing reads placement_type at run
--    time, so a resident who BECOMES bed_lease is skipped automatically.
--    Not covered: reactivate_resident() sets assigned_facility_id itself and
--    does not call this function; resident_stay rows are not touched.
--
-- 2. One-time correction: Robert Single (0443cb07-…) bed_lease -> in_house.
--    Guarded on the current value, so a re-run (or a value someone already
--    changed by hand) changes nothing. The resident audit trigger records it.
--
-- Proven against a throwaway PostgreSQL by scripts/verify-placement-type-sync-sql.sh
-- (supabase/tests/placement_type_sync/).

CREATE OR REPLACE FUNCTION public.sync_resident_from_assignment(p_resident_id text, p_bed_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_facility_id   uuid;
  v_room_id       uuid;
  v_llc_id        text;
  v_facility_type text;
begin
  if coalesce(p_resident_id,'') = '' or coalesce(p_bed_id,'') = '' then
    raise exception 'sync_resident_from_assignment requires resident_id and bed_id';
  end if;

  select f.id, r.id, f.llc_id, coalesce(f.facility_type, 'main')
    into v_facility_id, v_room_id, v_llc_id, v_facility_type
  from public.bed b
  join public.room r     on r.id = b.room_id
  join public.facility f on f.id = r.facility_id
  where b.id = p_bed_id::uuid;

  if v_facility_id is null then
    raise exception 'sync_resident_from_assignment: no facility resolved for bed %', p_bed_id;
  end if;

  update public.resident
     set assigned_facility_id = v_facility_id,
         assigned_room_id     = v_room_id,
         assigned_bed_id      = p_bed_id::uuid,
         llc_id               = v_llc_id,
         -- placement_type follows the destination home (see header).
         placement_type       = case
                                  when v_facility_type = 'bed_lease' then 'bed_lease'
                                  when placement_type = 'bed_lease'  then 'in_house'
                                  else placement_type
                                end,
         updated_at           = now()
   where id = p_resident_id::uuid;

  if not found then
    raise exception 'sync_resident_from_assignment: resident % not found', p_resident_id;
  end if;

  return jsonb_build_object(
    'status','synced',
    'resident_id', p_resident_id,
    'assigned_facility_id', v_facility_id,
    'assigned_room_id', v_room_id,
    'assigned_bed_id', p_bed_id,
    'llc_id', v_llc_id
  );
end;
$function$;

-- 2. Robert Single: moved from Northern Care Facility (bed lease) to
--    #10 Golden Residence Senior Care II on 2026-10-14. Owner chose 'in_house'.
update public.resident
   set placement_type = 'in_house',
       updated_at     = now()
 where id = '0443cb07-fb93-46d9-af28-71d83ab9f9d0'
   and placement_type = 'bed_lease';
