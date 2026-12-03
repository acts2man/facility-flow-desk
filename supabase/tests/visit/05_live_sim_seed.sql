-- Throwaway-cluster ONLY: makes a fresh database (after 00_local_fixture.sql) look like live as far as 04_live_fixture.sql and the
-- batch can tell: no overseer, no walkthrough object, seven active role-less logins, a mix of homes. Never run on live.
insert into public.facility (id, name, home_number, facility_type, status) values
  ('00000000-0000-0000-0000-0000000000b1', 'Sim home 2',  '2',  'main', 'active'),
  ('00000000-0000-0000-0000-0000000000b2', 'Sim home 10', '10', 'main', 'active'),
  ('00000000-0000-0000-0000-0000000000b3', 'Sim home 6',  '6',  'main', 'active'),
  ('00000000-0000-0000-0000-0000000000b4', 'Sim home 31', '31', 'main', 'active'),
  ('00000000-0000-0000-0000-0000000000b5', 'Sim home 14', '14', 'main', 'active'),
  ('00000000-0000-0000-0000-0000000000b6', 'Sim old',     '3',  'main', 'inactive'),
  ('00000000-0000-0000-0000-0000000000b7', 'Sim lease',   '40', 'bed_lease', 'active'),
  ('00000000-0000-0000-0000-0000000000b8', 'Sim no number', null, 'main', 'active');
insert into public.user_profile (id, email, display_name, role, is_active, created_at) values
  ('00000000-0000-0000-0000-0000000000c1', 'sim.admin@example.test',  'Sim admin',  'admin', true,  now() - interval '9 days'),
  ('00000000-0000-0000-0000-0000000000c2', 'sim.exec@example.test',   'Sim exec',   'user',  true,  now() - interval '8 days'),
  ('00000000-0000-0000-0000-0000000000c3', 'sim.staff1@example.test', 'Sim staff 1', 'staff', true,  now() - interval '7 days'),
  ('00000000-0000-0000-0000-0000000000c4', 'sim.staff2@example.test', 'Sim staff 2', 'staff', true,  now() - interval '6 days'),
  ('00000000-0000-0000-0000-0000000000c5', 'sim.off@example.test',    'Sim off',    'user',  false, now() - interval '10 days');
insert into public.functional_assignment (user_email, assigned_role) values
  ('sim.admin@example.test', 'app_manager'), ('sim.exec@example.test', 'executive_director');
-- a login that already has a home row but no role row must be skipped by the fixture
insert into public.user_facility_access (user_id, user_email, facility_id)
  values ('00000000-0000-0000-0000-0000000000c3', 'sim.staff1@example.test', '00000000-0000-0000-0000-0000000000b1');
