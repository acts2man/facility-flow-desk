-- Synthetic people and homes for the throwaway cluster ONLY. Needs: psql -v test_email=<the test login's address> (never committed).
\set ON_ERROR_STOP on

-- ids: u01.. people, f01.. homes (fixed so the checks can name them)
insert into public.user_profile (id, email, first_name, last_name, is_active, exclude_from_task_assignment, created_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'diana@example.test',   'Diana',   'Overseer', true,  false, '2026-01-01'),
  ('00000000-0000-0000-0000-0000000000a2', 'jackee@example.test',  'Jackee',  'Overseer', true,  false, '2026-01-02'),
  ('00000000-0000-0000-0000-0000000000a3', 'kristine@example.test','Kristine','Overseer', true,  false, '2026-01-03'),
  ('00000000-0000-0000-0000-0000000000a4', 'lyenna@example.test',  'Lyenna',  'Overseer', true,  false, '2026-01-04'),
  ('00000000-0000-0000-0000-0000000000a5', :'test_email',          'Test',    'Overseer', true,  false, '2026-01-05'),   -- the test login
  ('00000000-0000-0000-0000-0000000000a6', 'gone@example.test',    'Gone',    'Overseer', false, false, '2026-01-06'),   -- inactive
  ('00000000-0000-0000-0000-0000000000a7', 'skip@example.test',    'Skip',    'Overseer', true,  true,  '2026-01-07'),   -- excluded from task assignment
  ('00000000-0000-0000-0000-0000000000b1', 'julie@example.test',   'Julie',   'Teamlead', true,  false, '2026-01-08'),
  ('00000000-0000-0000-0000-0000000000b2', 'pio@example.test',     'Pio',     'Teamlead', true,  false, '2026-01-09'),
  ('00000000-0000-0000-0000-0000000000c1', 'una@example.test',     'Una',     'Director', true,  false, '2026-01-10');

insert into public.functional_assignment (user_email, assigned_role) values
  ('diana@example.test', 'home_overseer'), ('jackee@example.test', 'home_overseer'), ('kristine@example.test', 'home_overseer'),
  ('lyenna@example.test', 'home_overseer'), (:'test_email', 'home_overseer'), ('gone@example.test', 'home_overseer'),
  ('skip@example.test', 'home_overseer'),
  ('julie@example.test', 'compliance_manager'), ('pio@example.test', 'compliance_manager'),
  ('una@example.test', 'care_home_director');   -- a legacy spelling, normalised to home_director

-- homes. main + active is what overseer__my_homes() requires.
insert into public.facility (id, name, home_number, facility_type, status) values
  ('00000000-0000-0000-0000-00000000f001', '#1 Alder House',      '1',   'main',     'active'),
  ('00000000-0000-0000-0000-00000000f002', '#2 Birch House',      '2',   'main',     'active'),
  ('00000000-0000-0000-0000-00000000f003', '#3 Cedar House',      '3',   'main',     'active'),
  ('00000000-0000-0000-0000-00000000f005', '#5 Elm House',        ' 5 ', 'main',     'active'),   -- excluded home number (with spaces)
  ('00000000-0000-0000-0000-00000000f009', '#9 PRACTICE Home',    '9',   'main',     'active'),   -- practice by name
  ('00000000-0000-0000-0000-00000000f015', '#15 Fir House',       '15',  'main',     'active'),   -- 15 is NOT 5
  ('00000000-0000-0000-0000-00000000f0aa', 'No Number House',     null,  'main',     'active'),
  ('00000000-0000-0000-0000-00000000f0bb', '#20 Closed House',    '20',  'main',     'inactive'),
  ('00000000-0000-0000-0000-00000000f0cc', '#21 Lease House',     '21',  'bed_lease','active');

insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('00000000-0000-0000-0000-0000000000a1', 'diana@example.test',    '00000000-0000-0000-0000-00000000f001'),
  ('00000000-0000-0000-0000-0000000000a1', 'diana@example.test',    '00000000-0000-0000-0000-00000000f002'),
  ('00000000-0000-0000-0000-0000000000a1', 'diana@example.test',    '00000000-0000-0000-0000-00000000f005'),
  ('00000000-0000-0000-0000-0000000000a1', 'diana@example.test',    '00000000-0000-0000-0000-00000000f009'),
  ('00000000-0000-0000-0000-0000000000a2', 'jackee@example.test',   '00000000-0000-0000-0000-00000000f003'),
  ('00000000-0000-0000-0000-0000000000a2', 'jackee@example.test',   '00000000-0000-0000-0000-00000000f0aa'),
  ('00000000-0000-0000-0000-0000000000a3', 'kristine@example.test', '00000000-0000-0000-0000-00000000f002'),   -- shares home 2 with Diana
  ('00000000-0000-0000-0000-0000000000a3', 'kristine@example.test', '00000000-0000-0000-0000-00000000f0bb'),
  ('00000000-0000-0000-0000-0000000000a3', 'kristine@example.test', '00000000-0000-0000-0000-00000000f0cc'),
  ('00000000-0000-0000-0000-0000000000a4', 'lyenna@example.test',   '00000000-0000-0000-0000-00000000f003'),   -- shares home 3 with Jackee
  ('00000000-0000-0000-0000-0000000000a4', 'lyenna@example.test',   '00000000-0000-0000-0000-00000000f015'),
  ('00000000-0000-0000-0000-0000000000a5', :'test_email',           '00000000-0000-0000-0000-00000000f001'),
  ('00000000-0000-0000-0000-0000000000a6', 'gone@example.test',     '00000000-0000-0000-0000-00000000f002'),
  ('00000000-0000-0000-0000-0000000000a7', 'skip@example.test',     '00000000-0000-0000-0000-00000000f003');
