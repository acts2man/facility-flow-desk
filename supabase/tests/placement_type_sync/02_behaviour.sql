-- AFTER 20261017040744_placement_type_follows_destination_home: every move goes
-- through the real transfer_resident() -> sync_resident_from_assignment(), and
-- placement_type follows the DESTINATION home. Each check RAISEs on failure.
\set ON_ERROR_STOP on

create or replace function pg_temp.pt(rid uuid) returns text language sql as $$
  select coalesce(placement_type, 'NULL') from public.resident where id = rid $$;
create or replace function pg_temp.home(rid uuid) returns text language sql as $$
  select f.name from public.resident r join public.facility f on f.id = r.assigned_facility_id where r.id = rid $$;
create or replace function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got is distinct from want then raise exception 'FAIL: % — got %, want %', label, got, want; end if;
  raise notice 'ok: % — %', label, got;
end $$;

-- 0. The one-time correction ran: Robert (already at #10) is in_house.
select pg_temp.expect('Robert Single corrected by the migration (at ' || pg_temp.home('0443cb07-fb93-46d9-af28-71d83ab9f9d0') || ')',
                      pg_temp.pt('0443cb07-fb93-46d9-af28-71d83ab9f9d0'), 'in_house');

-- CASE 1: bed lease home -> regular home => in_house
select public.transfer_resident('c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000021003', '2026-10-17');
select pg_temp.expect('case 1: bed-lease resident moved Northern Care -> ' || pg_temp.home('c0000000-0000-0000-0000-000000000001'),
                      pg_temp.pt('c0000000-0000-0000-0000-000000000001'), 'in_house');

-- CASE 2: regular home -> bed lease home => bed_lease (from NULL)
select public.transfer_resident('c0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000002001', '2026-10-17');
select pg_temp.expect('case 2: regular (NULL) resident moved #21 -> ' || pg_temp.home('c0000000-0000-0000-0000-000000000002'),
                      pg_temp.pt('c0000000-0000-0000-0000-000000000002'), 'bed_lease');

-- CASE 3: any other move leaves the value alone
select public.transfer_resident('c0000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-000000021004', '2026-10-17');
select pg_temp.expect('case 3a: in_house regular -> regular (#10 -> #21) keeps in_house',
                      pg_temp.pt('c0000000-0000-0000-0000-000000000003'), 'in_house');
select public.transfer_resident('c0000000-0000-0000-0000-000000000004', 'b0000000-0000-0000-0000-000000010003', '2026-10-17');
select pg_temp.expect('case 3b: NULL regular -> regular (#21 -> #10) stays NULL',
                      pg_temp.pt('c0000000-0000-0000-0000-000000000004'), 'NULL');
select public.transfer_resident('c0000000-0000-0000-0000-000000000005', 'b0000000-0000-0000-0000-000000002002', '2026-10-17');
select pg_temp.expect('case 3c: bed lease -> bed lease (Northern Care -> Share The Care) stays bed_lease',
                      pg_temp.pt('c0000000-0000-0000-0000-000000000005'), 'bed_lease');
-- room change inside the same regular home
select public.transfer_resident('c0000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-000000021001', '2026-10-18');
select pg_temp.expect('case 3d: room change inside #21 keeps in_house',
                      pg_temp.pt('c0000000-0000-0000-0000-000000000003'), 'in_house');

-- Round trip: the case-2 resident goes back to a regular home => in_house.
select public.transfer_resident('c0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000010004', '2026-10-18');
select pg_temp.expect('round trip: back from bed lease to #10',
                      pg_temp.pt('c0000000-0000-0000-0000-000000000002'), 'in_house');

-- The rest of the sync still happens: home, room, bed and LLC follow the bed.
do $$
declare bad int;
begin
  select count(*) into bad
  from public.resident r
  join public.assignment a on a.resident_id = r.id and a.status = 'active'
  join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id join public.facility f on f.id = rm.facility_id
  where r.assigned_bed_id is distinct from a.bed_id or r.assigned_room_id is distinct from b.room_id
     or r.assigned_facility_id is distinct from f.id or r.llc_id is distinct from f.llc_id;
  if bad <> 0 then raise exception 'FAIL: % residents out of sync with their active assignment', bad; end if;
  raise notice 'ok: facility / room / bed / llc_id still synced for every resident';
end $$;

-- Direct call (Assignments page / convert-to-resident path) behaves the same.
update public.resident set placement_type = 'bed_lease' where id = 'c0000000-0000-0000-0000-000000000001';
select public.sync_resident_from_assignment('c0000000-0000-0000-0000-000000000001',
  (select bed_id::text from public.assignment where resident_id = 'c0000000-0000-0000-0000-000000000001' and status = 'active'));
select pg_temp.expect('direct sync call on a regular-home bed', pg_temp.pt('c0000000-0000-0000-0000-000000000001'), 'in_house');

do $$ begin raise notice 'placement_type_sync: all checks passed'; end $$;
