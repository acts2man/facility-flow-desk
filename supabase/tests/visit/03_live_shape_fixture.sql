-- Throwaway-cluster fixture ONLY (scripts/verify-walkthrough-visit-sql.sh): one real-shaped overseer with four homes, committed so the
-- live-shaped proof (02) has someone to borrow. Kept out of scripts/ because a repo test allows only AdminUsers.jsx to write the
-- user_facility_access table from src/, supabase/functions/ or scripts/.
insert into public.user_profile (id, email, role, is_active) values ('00000000-0000-0000-0000-0000000000e1', 'live-shape@proof.test', 'user', true);
insert into public.functional_assignment (user_email, assigned_role) values ('live-shape@proof.test', 'home_overseer');
insert into public.facility (id, name, home_number, facility_type, status)
  select ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid, 'Live-shape home ' || i, (100 + i)::text, 'main', 'active' from generate_series(1, 4) i;
insert into public.user_facility_access (user_id, user_email, facility_id)
  select '00000000-0000-0000-0000-0000000000e1', 'live-shape@proof.test', ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid from generate_series(1, 4) i;
-- stand-in logins for the by-role section (4) of 02: two role-less logins to borrow (a second overseer and a caregiver) and one login
-- per real role the section tries. Throwaway cluster only; live uses its own real logins.
insert into public.user_profile (id, email, role, is_active, created_at) values
  ('00000000-0000-0000-0000-0000000000f1', 'seat.spare1@proof.test', 'user', true, now() - interval '30 days'),
  ('00000000-0000-0000-0000-0000000000f2', 'seat.spare2@proof.test', 'user', true, now() - interval '29 days'),
  ('00000000-0000-0000-0000-0000000000f3', 'seat.lead@proof.test',   'user', true, now() - interval '28 days'),
  ('00000000-0000-0000-0000-0000000000f4', 'seat.hd@proof.test',     'user', true, now() - interval '27 days'),
  ('00000000-0000-0000-0000-0000000000f5', 'seat.exec@proof.test',   'user', true, now() - interval '26 days'),
  ('00000000-0000-0000-0000-0000000000f6', 'seat.acct@proof.test',   'user', true, now() - interval '25 days'),
  ('00000000-0000-0000-0000-0000000000f7', 'seat.homeadmin@proof.test', 'user', true, now() - interval '24 days'),
  ('00000000-0000-0000-0000-0000000000f8', 'seat.appmgr@proof.test', 'user', true, now() - interval '23 days');
insert into public.functional_assignment (user_email, assigned_role) values
  ('seat.lead@proof.test', 'compliance_manager'), ('seat.hd@proof.test', 'home_director'), ('seat.exec@proof.test', 'executive_director'),
  ('seat.acct@proof.test', 'accounting_manager'), ('seat.homeadmin@proof.test', 'home_admin'), ('seat.appmgr@proof.test', 'app_manager');
