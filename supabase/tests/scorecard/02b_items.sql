-- Test items (codes start ZW / ZT so they never collide with the real seed). Every other scorecard item is switched off
-- INSIDE the transaction so the real seed, when present, does not change the vectors.
update public.scorecard_item set active = false where code not like 'ZT-%';
insert into public.walkthrough_item (code, section, section_label, sort, label, category) values
  ('ZW1', 'forms', 'Forms', 9001, 'Test question one', 'cleaning'),
  ('ZW2', 'forms', 'Forms', 9002, 'Test question two', 'cleaning'),
  ('ZW3', 'forms', 'Forms', 9003, 'Test question three (shared)', 'cleaning'),
  ('ZW4', 'forms', 'Forms', 9004, 'Test question four (never answered)', 'cleaning'),
  ('ZW5', 'forms', 'Forms', 9005, 'Test question five', 'cleaning');
insert into public.scorecard_item (code, scorecard, sort, label, kind, starts_na, active) values
  ('ZT-R1', 'resident', 1, 'Test resident item 1', 'rated', false, true),
  ('ZT-R2', 'resident', 2, 'Test resident item 2 (two sources)', 'rated', false, true),
  ('ZT-R3', 'resident', 3, 'Test resident item 3 (shared source)', 'rated', false, true),
  ('ZT-R4', 'resident', 4, 'Test resident item 4 (shared source)', 'rated', false, true),
  ('ZT-R5', 'resident', 5, 'Test resident item 5 (source never answered)', 'rated', false, true),
  ('ZT-R6', 'resident', 6, 'Test resident item 6 (starts N/A)', 'rated', true, true),
  ('ZT-R7', 'resident', 7, 'Test resident item 7 (rating only)', 'rating_only', false, true),
  ('ZT-F1', 'facility', 1, 'Test facility item 1 (shared source)', 'rated', false, true),
  ('ZT-S1', 'staff', 1, 'Test staff item 1', 'rated', false, true);
insert into public.scorecard_item_source values
  ('ZT-R1', 'ZW1'), ('ZT-R2', 'ZW1'), ('ZT-R2', 'ZW2'), ('ZT-R3', 'ZW3'), ('ZT-R4', 'ZW3'), ('ZT-R5', 'ZW4'),
  ('ZT-R6', 'ZW5'), ('ZT-F1', 'ZW3'), ('ZT-S1', 'ZW1');
-- the portal is open today (Pacific) inside this transaction, as the Slice 1 proof does
update public.overseer_portal_settings set value = to_char(public.overseer__today(), 'YYYY-MM-DD') where key = 'portal_opens_on';
