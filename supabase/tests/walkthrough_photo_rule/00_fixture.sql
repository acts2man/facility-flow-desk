-- Cast for the photo-rule matrix on a throwaway cluster. Nothing here runs on live.
-- One overseer, one home she is assigned to, the portal open, and a home director (whom the urgent alert names).
insert into public.user_profile (id, email, role, is_active, exclude_from_task_assignment) values
  ('a0000000-0000-4000-8000-000000000001', 'overseer@photo-rule.test', 'user', true, false),
  ('a0000000-0000-4000-8000-000000000002', 'director@photo-rule.test', 'user', true, false)
on conflict (id) do nothing;

insert into public.facility (id, name, home_number, facility_type, status)
values ('a0000000-0000-4000-8000-0000000000f1', '#91 Photo Rule Home', '91', 'main', 'active')
on conflict (id) do nothing;

insert into public.functional_assignment (user_email, assigned_role, care_home_id) values
  ('overseer@photo-rule.test', 'home_overseer', ''),
  ('director@photo-rule.test', 'home_director', '');

insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('a0000000-0000-4000-8000-000000000001', 'overseer@photo-rule.test', 'a0000000-0000-4000-8000-0000000000f1');

-- Submit is only open once the portal is.
update public.overseer_portal_settings set value = '2026-01-01' where key = 'portal_opens_on';
