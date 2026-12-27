-- Ratu Pio Vunimatana: active licensee of home 19 and Team Lead (owner, 2026-12-27).
-- His staff record was added inactive on 2026-12-27. This only turns the record on and adds the
-- Team Lead role row. It does not touch his CRM login or its permissions, his vendor link, rates or payout type.
-- Idempotent.

update public.staff s
   set status = 'active'
 where s.first_name = 'Ratu Pio' and s.last_name = 'Vunimatana'
   and s.role = 'licensee' and s.do_not_rehire = false and s.status <> 'active';

update public.staff_role_assignment r
   set status = 'active'
  from public.staff s, public.facility f
 where r.staff_id = s.id and r.facility_id = f.id
   and s.first_name = 'Ratu Pio' and s.last_name = 'Vunimatana' and s.status = 'active'
   and r.staff_role = 'licensee' and f.home_number::text = '19' and r.status <> 'active';

insert into public.staff_role_assignment (staff_id, facility_id, staff_role, is_primary, status)
select s.id, f.id, 'team_lead', false, 'active'
  from public.staff s
  join public.facility f on f.home_number::text = '19'
 where s.first_name = 'Ratu Pio' and s.last_name = 'Vunimatana' and s.status = 'active'
   and not exists (select 1 from public.staff_role_assignment x
                    where x.staff_id = s.id and x.facility_id = f.id and x.staff_role = 'team_lead');
