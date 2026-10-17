-- BEFORE the migration: the live code path reproduces the bug. A bed-lease
-- resident transferred into a regular home keeps 'bed_lease'. Rolled back, so
-- the scenario rows are untouched for the real proof.
\set ON_ERROR_STOP on
begin;
select public.transfer_resident('c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000021003', '2026-10-17');
do $$
declare v text; h text;
begin
  select r.placement_type, f.name into v, h from public.resident r join public.facility f on f.id = r.assigned_facility_id
   where r.id = 'c0000000-0000-0000-0000-000000000001';
  if v is distinct from 'bed_lease' or h <> '#21 Golden Legacy Elderly Care' then
    raise exception 'FAIL: expected the OLD code to leave bed_lease at #21, got % at %', v, h;
  end if;
  raise notice 'ok: before the fix, bed-lease -> regular transfer leaves placement_type = % (home moved to %)', v, h;
end $$;
rollback;
