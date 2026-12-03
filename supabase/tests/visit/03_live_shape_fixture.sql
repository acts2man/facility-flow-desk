-- Throwaway-cluster fixture ONLY (scripts/verify-walkthrough-visit-sql.sh): one real-shaped overseer with four homes, committed so the
-- live-shaped proof (02) has someone to borrow. Kept out of scripts/ because a repo test allows only AdminUsers.jsx to write the
-- user_facility_access table from src/, supabase/functions/ or scripts/.
insert into public.user_profile (id, email, role, is_active) values ('00000000-0000-0000-0000-0000000000e1', 'live-shape@proof.test', 'user', true);
insert into public.functional_assignment (user_email, assigned_role) values ('live-shape@proof.test', 'home_overseer');
insert into public.facility (id, name, home_number, facility_type, status)
  select ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid, 'Live-shape home ' || i, (100 + i)::text, 'main', 'active' from generate_series(1, 4) i;
insert into public.user_facility_access (user_id, user_email, facility_id)
  select '00000000-0000-0000-0000-0000000000e1', 'live-shape@proof.test', ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid from generate_series(1, 4) i;
