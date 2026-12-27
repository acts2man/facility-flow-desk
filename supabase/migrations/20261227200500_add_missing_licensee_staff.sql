-- Add the licensees who had no staff record, and the licensee role rows people already hold elsewhere.
-- Source: owner's licensee list by home (2026-12-23). Additive only: nothing is updated or deleted
-- except linking two existing vendor rows to their new staff record (staff_id was null).
-- New staff are INACTIVE (no scheduling, tasks or pay-period activity) until someone turns them on.
-- Idempotent: every insert is skipped if the person / role row already exists.

-- 1) New licensee staff records (own-company licensee pay = owner draw).
insert into public.staff (first_name, last_name, role, status, default_payout_type, assigned_facility_id, notes)
select v.fn, v.ln, 'licensee', 'inactive', 'owner_draw',
       (select f.id from public.facility f where f.home_number::text = v.home limit 1),
       'Licensee record added 2026-12-27 so payments and the home list have a name. Inactive until turned on.'
from (values
  ('Salote', 'Lewis', '7'),
  ('Ratu Pio', 'Vunimatana', '19'),
  ('Murphy', 'Gant', '31')
) as v(fn, ln, home)
where not exists (
  select 1 from public.staff s
  where lower(s.first_name) = lower(v.fn) and lower(s.last_name) = lower(v.ln)
);

-- 2) Licensee role rows (one per home) for the three new records.
insert into public.staff_role_assignment (staff_id, facility_id, staff_role, is_primary, status)
select s.id, f.id, 'licensee', (f.home_number::text = v.first_home), 'inactive'
from (values
  ('Salote', 'Lewis', '7', '7'), ('Salote', 'Lewis', '24', '7'), ('Salote', 'Lewis', '25', '7'),
  ('Ratu Pio', 'Vunimatana', '19', '19'),
  ('Murphy', 'Gant', '31', '31')
) as v(fn, ln, home, first_home)
join public.staff s on lower(s.first_name) = lower(v.fn) and lower(s.last_name) = lower(v.ln)
join public.facility f on f.home_number::text = v.home
where s.status = 'inactive' and s.role = 'licensee'
  and not exists (
    select 1 from public.staff_role_assignment x
    where x.staff_id = s.id and x.facility_id = f.id and x.staff_role = 'licensee'
  );

-- 3) Link existing payee vendors to the new staff records (only where not linked yet).
update public.vendor v set staff_id = s.id
from public.staff s
where v.staff_id is null
  and ((v.id = '3d32a2cf-02f0-4ff3-8dfa-5396bb5111ad' and s.first_name = 'Ratu Pio' and s.last_name = 'Vunimatana')
    or (v.id = '7c604e9b-6864-49fc-a4f5-0d52ce2624ef' and s.first_name = 'Murphy' and s.last_name = 'Gant'));

-- 4) Licensee role rows for people who already have a staff record (active people only).
insert into public.staff_role_assignment (staff_id, facility_id, staff_role, is_primary, status)
select s.id, f.id, 'licensee', false, 'active'
from (values
  ('d246da82-1997-4b53-9b02-8d2d5302c596'::uuid, '10'),                                         -- Tevita Kaloulasulasu
  ('5a289356-f4be-4383-9f49-785c4c7738ec'::uuid, '30'),                                         -- Veniana Banuve
  ('07c48605-bbaa-425b-8de9-a3899589a8c2'::uuid, '9'), ('07c48605-bbaa-425b-8de9-a3899589a8c2'::uuid, '12'),
  ('07c48605-bbaa-425b-8de9-a3899589a8c2'::uuid, '13'), ('07c48605-bbaa-425b-8de9-a3899589a8c2'::uuid, '17'), -- Yelena Bigelow
  ('7f9bf6aa-cf03-4086-9215-49b504c59436'::uuid, '5'), ('7f9bf6aa-cf03-4086-9215-49b504c59436'::uuid, '15'),
  ('7f9bf6aa-cf03-4086-9215-49b504c59436'::uuid, '20')                                          -- Una Waqalala
) as v(staff_id, home)
join public.staff s on s.id = v.staff_id and s.status = 'active'
join public.facility f on f.home_number::text = v.home
where not exists (
  select 1 from public.staff_role_assignment x
  where x.staff_id = s.id and x.facility_id = f.id and x.staff_role = 'licensee'
);
