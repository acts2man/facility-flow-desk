-- One-time catch-up for the trigger in 20270104031000: open alerts whose home is not the home the
-- resident now lives in (read on live 2026-12-31: 18 of 364 open resident alerts). Routing columns
-- only; nothing resolved or deleted. Guarded: open alerts that carry a home, resident has a current home.
set local lock_timeout = '3s';

update public.system_alert s
   set facility_id = r.assigned_facility_id,
       llc_id      = coalesce(r.llc_id, s.llc_id),
       updated_at  = now()
  from public.resident r
 where r.id = s.resident_id
   and s.resolved_at is null
   and s.facility_id is not null
   and r.assigned_facility_id is not null
   and s.facility_id <> r.assigned_facility_id;
