insert into public.user_profile (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'mgr@example.test'), ('00000000-0000-0000-0000-0000000000b1', 'kg@example.test'),
  ('00000000-0000-0000-0000-0000000000c1', 'out@example.test');
insert into public.functional_assignment values ('mgr@example.test', 'app_manager'), ('kg@example.test', 'home_overseer');
insert into public.facility (id, name, home_number) values
  ('11111111-1111-1111-1111-111111111116', 'Sixteen', '16'), ('11111111-1111-1111-1111-111111111128', 'Twenty-eight', '28'),
  ('11111111-1111-1111-1111-111111111105', 'Tester', '5');
insert into public.proof_scope values ('00000000-0000-0000-0000-0000000000b1', '11111111-1111-1111-1111-111111111116');
