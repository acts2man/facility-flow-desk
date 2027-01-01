-- Home #26 (Legacy Senior Care, LLC-0007) is temporarily shut down; it will reopen later under a
-- different LLC. Leadership decision 2026-12-31. Sets the home inactive so it can be reactivated.
-- Nothing is deleted; the LLC, rooms, beds, staff role rows, invoices and history are untouched.
-- Read on live before writing: 0 current assignments, 0 future shifts, 0 open tasks, no active
-- billing profile on an open assignment. Open invoices stay open (they are history and keep
-- pointing at the home). Guarded: exact id, only while still active, no-op otherwise.
set local lock_timeout = '3s';

update public.facility
   set status = 'inactive', updated_at = now()
 where id = '5244396a-034c-42e9-b09c-8fa7cb780dc8'
   and home_number = '26'
   and status = 'active'
   and not exists (
     select 1
       from public.assignment a
       join public.bed b on b.id = a.bed_id
       join public.room r on r.id = b.room_id
      where r.facility_id = facility.id
        and (a.end_date is null
             or a.end_date >= (now() at time zone 'America/Los_Angeles')::date)
   );
