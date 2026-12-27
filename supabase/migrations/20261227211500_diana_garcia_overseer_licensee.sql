-- Diana Garcia (also "Diana Garcia Lara", one person): licensee of homes 4/21/22 and administrator
-- overseer of homes 4/18/21/22 (owner, 2026-12-27). Her existing staff record was an inactive caregiver at #4
-- with no time cards, payments or shifts, so it is reactivated and re-roled rather than duplicated.
-- Idempotent. Pay rate, payout type and vendor link are left as they are.

update public.staff s
   set role = 'administrator_overseer',
       status = 'active',
       aka_names = case when 'Diana Garcia Lara' = any(s.aka_names) then s.aka_names
                        else array_append(s.aka_names, 'Diana Garcia Lara') end
 where s.id = '488fdd4d-205c-449c-a973-3e2cb67df2fd'
   and s.first_name = 'Diana' and s.last_name = 'Garcia'
   and s.do_not_rehire = false
   and (s.role is distinct from 'administrator_overseer' or s.status <> 'active'
        or not ('Diana Garcia Lara' = any(s.aka_names)));

insert into public.staff_role_assignment (staff_id, facility_id, staff_role, is_primary, status)
select '488fdd4d-205c-449c-a973-3e2cb67df2fd'::uuid, f.id, v.role, (v.role = 'administrator_overseer' and f.home_number::text = '4'), 'active'
from (values
  ('administrator_overseer','4'), ('administrator_overseer','18'), ('administrator_overseer','21'), ('administrator_overseer','22'),
  ('licensee','4'), ('licensee','21'), ('licensee','22')
) as v(role, home)
join public.facility f on f.home_number::text = v.home
where exists (select 1 from public.staff s where s.id = '488fdd4d-205c-449c-a973-3e2cb67df2fd' and s.status = 'active')
  and not exists (
    select 1 from public.staff_role_assignment x
    where x.staff_id = '488fdd4d-205c-449c-a973-3e2cb67df2fd' and x.facility_id = f.id and x.staff_role = v.role
  );
