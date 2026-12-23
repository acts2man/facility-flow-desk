-- Fixture for the DRESS REHEARSAL of the live batch on the throwaway cluster (never used on live): the cast the live batch finds by e-mail / role.
insert into public.user_profile (id, email, role, is_active, exclude_from_task_assignment) values
  ('9951dc70-566d-4dca-af54-24f110540de3', 'overseer.test@rehearsal.test', 'user', true, true),
  ('00000000-0000-0000-0000-0000000000a2', 'o2@rehearsal.test', 'user', true, false),
  ('00000000-0000-0000-0000-0000000000c1', 'plain@rehearsal.test', 'user', true, false),
  ('7c46209b-2489-4f63-a2eb-8dacb8e0f1a0', 'nina@rehearsal.test', 'user', true, false),
  ('00000000-0000-0000-0000-0000000000d1', 'tl@rehearsal.test', 'user', true, false),
  ('00000000-0000-0000-0000-0000000000d4', 'hd@rehearsal.test', 'user', true, false),
  ('00000000-0000-0000-0000-0000000000d6', 'ops@rehearsal.test', 'user', true, false)
on conflict (id) do nothing;
insert into public.facility (id, name, home_number, facility_type, status) values ('df1ccc79-5604-445d-b804-bdac3b56adc7', '#5 Rehearsal Home', '5', 'main', 'active') on conflict (id) do nothing;
insert into public.functional_assignment (user_email, assigned_role, care_home_id) values
  ('overseer.test@rehearsal.test', 'home_overseer', ''), ('o2@rehearsal.test', 'home_overseer', ''), ('nina@rehearsal.test', 'executive_director', ''),
  ('tl@rehearsal.test', 'compliance_manager', 'df1ccc79-5604-445d-b804-bdac3b56adc7'), ('hd@rehearsal.test', 'home_director', ''), ('ops@rehearsal.test', 'operations', '');
insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('9951dc70-566d-4dca-af54-24f110540de3', 'overseer.test@rehearsal.test', 'df1ccc79-5604-445d-b804-bdac3b56adc7'),
  ('00000000-0000-0000-0000-0000000000a2', 'o2@rehearsal.test', 'df1ccc79-5604-445d-b804-bdac3b56adc7');
insert into public.overseer_practice_access (user_id) values ('9951dc70-566d-4dca-af54-24f110540de3') on conflict do nothing;
update public.overseer_portal_settings set value = '2026-01-01' where key = 'portal_opens_on';
insert into public.overseer_rule (key, value) values ('page_open.visit_guide', '"false"'::jsonb), ('visit_grace_minutes', '5'::jsonb) on conflict (key) do update set value = excluded.value;
