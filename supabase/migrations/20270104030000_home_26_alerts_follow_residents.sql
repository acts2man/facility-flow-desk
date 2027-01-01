-- Open alerts for residents who moved out of Home #26 on 2026-11-29 still carried that home's
-- facility_id / llc_id (stamped when the alert was first raised; the daily sync only updates the
-- text). Re-point them at the resident's CURRENT home and company so they show under the right
-- home. Routing data only: nothing resolved, no text, severity, role or task changed.
-- Guarded: only open alerts still on Home #26 whose resident now lives at a different home.
set local lock_timeout = '3s';

update public.system_alert s
   set facility_id = r.assigned_facility_id,
       llc_id      = coalesce(r.llc_id, s.llc_id),
       updated_at  = now()
  from public.resident r
 where r.id = s.resident_id
   and s.resolved_at is null
   and s.facility_id = '5244396a-034c-42e9-b09c-8fa7cb780dc8'
   and r.assigned_facility_id is not null
   and r.assigned_facility_id <> s.facility_id;
